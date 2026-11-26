import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { folderPaths } from './project.mjs';
import { isInside, normPath } from './paths.mjs';
import { ledgerFiles } from './topic.mjs';
import { loadEvents } from './signals.mjs';
import { listProposals, metricValue, writeProposal } from './proposals.mjs';
import { scrub } from './scrub.mjs';
import { defaultRules, errorLines, normalizeError, signature } from './loop.mjs';
import { readEntries, serialize } from './knowledge.mjs';

export const MIN_SESSIONS = 3;
export const N_RANGE = [3, 6];
const TOP = 3;
const TRIVIAL = new Set(['Read', 'Grep', 'Glob']);
const REPO = normPath(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));

export const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

export function firstWord(cmd) {
  let s = String(cmd ?? '').trim();
  for (;;) {
    const cd = /^(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i.exec(s);
    const env = /^[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+/.exec(s);
    const m = cd ?? env;
    if (!m) break;
    s = s.slice(m[0].length);
  }
  const w = (/^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(s) ?? []).slice(1).find(Boolean) ?? '';
  return basename(w.replace(/\\/g, '/')).replace(/\.(?:exe|cmd|bat|ps1)$/i, '') || '?';
}

export function toolToken(name, input = {}) {
  if (name === 'Bash' || name === 'PowerShell') return `${name}:${firstWord(input.command)}`;
  if (name === 'Skill') return `Skill:${input.skill ?? '?'}`;
  if (name === 'Agent' || name === 'Task') return `Agent:${input.subagent_type ?? 'general-purpose'}`;
  return String(name);
}

const cwdRe = /"cwd":"((?:[^"\\]|\\.)*)"/;

export async function readTranscript(file, { accept } = {}) {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let cwd = null;
  const tokens = [];
  const seen = new Set();
  for await (const line of rl) {
    if (cwd == null) {
      const m = cwdRe.exec(line);
      if (m) {
        try { cwd = JSON.parse(`"${m[1]}"`); } catch { }
        if (cwd != null && accept && !accept(cwd)) { rl.close(); return { cwd, tokens: [], skipped: true }; }
      }
    }
    if (!line.includes('"tool_use"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type !== 'assistant' || e.isSidechain) continue;
    for (const b of e.message?.content ?? []) {
      if (b?.type !== 'tool_use' || seen.has(b.id)) continue;
      if (b.id) seen.add(b.id);
      const t = toolToken(b.name, b.input);
      if (tokens.at(-1) !== t) tokens.push(t);
    }
  }
  return { cwd, tokens, skipped: false };
}

const encodeDir = (p) => p.replace(/[^A-Za-z0-9]/g, '-').toLowerCase();

export function candidateFiles(roots, { dir = projectsDir(), since = -Infinity, limit = Infinity } = {}) {
  if (!existsSync(dir)) return [];
  const prefixes = roots.map(encodeDir);
  const files = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory() || !prefixes.some((p) => d.name.toLowerCase().startsWith(p))) continue;
    for (const f of readdirSync(join(dir, d.name), { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const file = join(dir, d.name, f.name);
      const mtime = statSync(file).mtimeMs;
      if (mtime >= since) files.push({ file, mtime, session: f.name.slice(0, -6) });
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

export function findPatterns(sessions, { minSessions = MIN_SESSIONS, skills = [] } = {}) {
  const bySeq = new Map();
  for (const s of sessions) {
    const mine = new Set();
    for (let n = N_RANGE[0]; n <= N_RANGE[1]; n++) {
      for (let i = 0; i + n <= s.tokens.length; i++) mine.add(s.tokens.slice(i, i + n).join('\u0001'));
    }
    for (const k of mine) {
      if (!bySeq.has(k)) bySeq.set(k, []);
      bySeq.get(k).push(s.session);
    }
  }
  const skillSet = new Set(skills);
  const covered = (toks) => toks.some((t) => t.startsWith('Skill:') && skillSet.has(t.slice(6).split(':').at(-1)));
  const out = [];
  for (const [k, ids] of bySeq) {
    if (ids.length < minSessions) continue;
    const tokens = k.split('\u0001');
    if (tokens.every((t) => TRIVIAL.has(t)) || covered(tokens)) continue;
    out.push({ tokens, sessions: ids, length: tokens.length, score: ids.length * tokens.length });
  }
  return out.sort((a, b) => b.score - a.score || b.length - a.length || a.tokens.join().localeCompare(b.tokens.join()));
}

export function distinct(patterns, n = Infinity) {
  const key = (p) => `\u0001${p.tokens.join('\u0001')}\u0001`;
  const picked = [];
  for (const p of patterns) {
    if (picked.length >= n) break;
    const k = key(p);
    if (picked.some((q) => key(q).includes(k) || k.includes(key(q)))) continue;
    picked.push(p);
  }
  return picked;
}

export function pluginSkills(root = join(REPO, 'plugin', 'skills')) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

const shortId = (id) => String(id).slice(0, 8);
const word = (t) => (t.split(':').at(-1) || t).toLowerCase().replace(/^mcp__/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function skillName(tokens) {
  const words = [...new Set(tokens.map(word).filter(Boolean))].slice(0, 3);
  const h = createHash('sha256').update(tokens.join('\u0001')).digest('hex').slice(0, 6);
  return `flow-${words.join('-').slice(0, 30).replace(/-+$/, '')}-${h}`;
}

function readSensitive(wsPath) {
  try { return JSON.parse(readFileSync(join(wsPath, 'sensitive.json'), 'utf8')); } catch { return {}; }
}

export function draftSkill(p, { sensitive, baseline = 'n/a', days } = {}) {
  const clean = (s) => scrub(s, { sensitive }).text;
  const name = skillName(p.tokens);
  const target = `plugin/skills/${name}/SKILL.md`;
  const steps = p.tokens.map((t) => clean(t));
  const flow = steps.join(' -> ');
  const examples = p.sessions.slice(0, 5).map(shortId);
  const body = [
    '---',
    `name: ${name}`,
    `description: Repeated flow (${p.sessions.length} sessions) - ${flow}. Use when starting this sequence by hand.`,
    '---',
    '',
    `# ${name}`,
    '',
    'Steps (mined from session transcripts; refine before applying):',
    ...steps.map((s, i) => `${i + 1}. ${s}`),
  ];
  const diff = [`--- /dev/null`, `+++ b/${target}`, `@@ -0,0 +1,${body.length} @@`, ...body.map((l) => `+${l}`), ''].join('\n');
  return {
    title: clean(`Skill for repeated flow: ${flow}`).slice(0, 200),
    kind: 'skill',
    target,
    repo: REPO,
    metric: 'tokens_per_task',
    baseline: String(baseline),
    expected: 'lower tokens_per_task on runs using the skill',
    evidence: [
      `steps: ${flow}`,
      `seen in ${p.sessions.length} sessions${days ? ` over ${days} days` : ''} (score ${p.score}); examples: ${examples.join(', ')}`,
      `eval: given a task needing ${flow}, the skill triggers and runs the ${steps.length} steps in order; same result with fewer tool calls than without it`,
      'eval: an unrelated task does not trigger the skill',
    ].map(clean),
    diff,
  };
}

export function ledgerFlows(wsPath) {
  const flows = [];
  for (const f of ledgerFiles(wsPath)) {
    const d = { name: basename(dirname(f)) };
    const tokens = [];
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const t = e?.tool ?? e?.type;
      if (t && tokens.at(-1) !== t) tokens.push(String(t));
    }
    flows.push({ session: d.name, tokens });
  }
  return flows;
}

export function skillCandidates(wsPath, { skills = pluginSkills(), limit = TOP } = {}) {
  const found = distinct(findPatterns(ledgerFlows(wsPath), { minSessions: 2, skills }), limit);
  return found.map((p) => ({ tokens: p.tokens, specs: p.sessions, length: p.length, score: p.score, skill: skillName(p.tokens) }));
}


export const MIN_FAIL_TASKS = 3;
export const MIN_FAIL_SPECS = 2;

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '');

function taskOfFile(file) {
  const base = basename(file, '.jsonl');
  if (basename(dirname(file)) === 'subagents') return { session: basename(dirname(dirname(file))), agent: base.replace(/^agent-/, '') };
  return { session: base, agent: 'main' };
}

const stepOf = (name, input, cwd) => {
  const sig = signature(name, input, cwd);
  if (name === 'Bash' || name === 'PowerShell') return sig;
  const p = input?.file_path ?? input?.notebook_path;
  return typeof p === 'string' && p ? `${name} ${basename(p.replace(/\\/g, '/'))}` : String(name);
};

const EXEC = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell']);

export async function transcriptFailures(file, maxError) {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const uses = [];
  const seen = new Set();
  const results = new Map();
  let cwd;
  for await (const line of rl) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    cwd ??= e.cwd;
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    const u = e.message?.usage;
    const tokens = (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0);
    for (const b of content) {
      if (b?.type === 'tool_use' && b.id && !seen.has(b.id)) {
        seen.add(b.id);
        uses.push({ id: b.id, name: b.name, input: b.input, tokens, msg: e.message?.id });
      } else if (b?.type === 'tool_result' && b.tool_use_id) {
        results.set(b.tool_use_id, { error: b.is_error === true, text: textOf(b.content) });
      }
    }
  }
  const out = [];
  const counted = new Set();
  uses.forEach((u, i) => {
    const r = results.get(u.id);
    if (!r?.error) return;
    const next = uses.slice(i + 1).find((x) => EXEC.has(x.name) && results.has(x.id) && !results.get(x.id).error);
    if (!next) return;
    const tokens = u.msg && counted.has(u.msg) ? 0 : u.tokens;
    if (u.msg) counted.add(u.msg);
    out.push({ err: normalizeError(errorLines(r.text).join(' | '), maxError), step: stepOf(next.name, next.input, cwd), tokens, id: u.id });
  });
  return out;
}

const specOfEvent = (e) => (typeof e.spec === 'string' && e.spec ? e.spec : e._src && basename(e._src) === 'ledger.jsonl' ? basename(dirname(e._src)) : null);

const trunc = (s, n) => (s.length > n ? s.slice(0, n) : s);
export const safeTrigger =(err) => trunc(err, 120).replace(/^[\s/]+/, '');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'convention';

function nextKnowledgeId(wsPath) {
  const used = readEntries(join(wsPath, 'knowledge')).map((e) => Number(e.id.slice(1)));
  for (const p of listProposals(wsPath)) {
    const m = /(?:^|[\\/])K(\d+)-[^\\/]*$/.exec(String(p.target));
    if (m) used.push(Number(m[1]));
  }
  return `K${Math.max(0, ...used) + 1}`;
}

function draftConvention(wsPath, g, { sensitive, baseline, days, now }) {
  const clean = (s) => scrub(s, { sensitive }).text;
  const id = nextKnowledgeId(wsPath);
  const [step, count] = g.steps[0];
  const title = clean(`Repeated error: ${trunc(g.error, 60)}`);
  const entry = {
    id, type: 'convention', tier: 'workspace', title, applies_to: {}, confidence: 0.5, hits: 0, supersedes: [],
    created: new Date(now).toISOString().slice(0, 10), last_used: new Date(now).toISOString().slice(0, 10),
    source: 'mine-failures', triggers: g.triggers.map(clean),
    body: trunc(clean(`Error "${g.error}" recurred in ${g.tasks} tasks across ${g.specs} specs. What resolved it: ${step} (${count}x). Do that instead of retrying the same step.`), 580),
  };
  const target = `knowledge/${id}-${slug(title)}.md`;
  const lines = serialize(entry).replace(/\n$/, '').split('\n');
  return {
    title,
    kind: 'convention',
    component: 'memory',
    scope: 'domain',
    target,
    repo: wsPath,
    metric: 'tokens_per_task',
    baseline: String(baseline),
    expected: 'fewer failed attempts on this error; lower tokens_per_task',
    evidence: [
      `failure-signature: ${g.hash}`,
      `error: ${g.error}`,
      `${g.tasks} tasks across ${g.specs} specs${days ? ` in ${days} days` : ''}: ${g.specList.join(', ')}`,
      `token cost of failed attempts: ${g.tokens}`,
      `resolving steps: ${g.steps.map(([s, n]) => `${s} (${n}x)`).join(', ')}`,
      `events: ${g.evidence.slice(0, 50).join(', ')}`,
    ].map(clean),
    diff: ['--- /dev/null', `+++ b/${target}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`), ''].join('\n'),
  };
}

export async function mineFailures(wsPath, { days = 14, dryRun = false, dir, now = Date.now() } = {}) {
  const maxError = defaultRules().maxError;
  const since = now - days * 864e5;
  const all = loadEvents(wsPath);
  const specOfSession = new Map();
  for (const e of all) {
    const s = specOfEvent(e);
    if (e.session && s && !specOfSession.has(e.session)) specOfSession.set(e.session, s);
  }
  const groups = new Map();
  const group = (err) => {
    if (!groups.has(err)) groups.set(err, { error: err, taskKeys: new Set(), specSet: new Set(), unattr: new Set(), evidence: [], tokens: 0, steps: new Map() });
    return groups.get(err);
  };
  const addTask = (g, session, agent, spec) => {
    g.taskKeys.add(`${session}:${agent}`);
    const s = spec ?? specOfSession.get(session);
    if (s) g.specSet.add(s);
    else g.unattr.add(`${session}:${agent}`);
  };

  for (const e of all) {
    if (e.type !== 'loop.redirect' || typeof e.err !== 'string' || !e.err) continue;
    const t = Date.parse(e.ts);
    if (!Number.isNaN(t) && t < since) continue;
    const g = group(e.err);
    addTask(g, e.session ?? `ev-${e.id}`, e.agent ?? 'main', specOfEvent(e));
    if (e.id) g.evidence.push(e.id);
  }

  const roots = [wsPath, ...folderPaths(wsPath)].map(normPath);
  let files = 0;
  for (const f of candidateFiles(roots, { dir, since })) {
    const list = [f.file];
    const sub = join(dirname(f.file), f.session, 'subagents');
    if (existsSync(sub)) {
      for (const s of readdirSync(sub)) if (s.endsWith('.jsonl') && statSync(join(sub, s)).mtimeMs >= since) list.push(join(sub, s));
    }
    for (const file of list) {
      files++;
      const { session, agent } = taskOfFile(file);
      for (const x of await transcriptFailures(file, maxError)) {
        const g = group(x.err);
        addTask(g, session, agent);
        g.tokens += x.tokens;
        g.steps.set(x.step, (g.steps.get(x.step) ?? 0) + 1);
        g.evidence.push(`${session}/${agent}#${x.id}`);
      }
    }
  }

  const sensitive = readSensitive(wsPath);
  const all3 = [...groups.values()].map((g) => ({
    error: g.error, tasks: g.taskKeys.size, specs: g.specSet.size, specList: [...g.specSet].sort(), tokens: g.tokens, evidence: g.evidence,
    steps: [...g.steps].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    triggers: [safeTrigger(g.error)], hash: createHash('sha256').update(g.error).digest('hex').slice(0, 10), unattr: g.unattr.size,
  })).filter((g) => g.tasks >= MIN_FAIL_TASKS && g.steps.length);
  const unattributed = all3.filter((g) => g.specs < MIN_FAIL_SPECS && g.specs + g.unattr >= MIN_FAIL_SPECS).length;
  let unsafeTrigger = 0;
  const found = all3
    .filter((g) => g.specs >= MIN_FAIL_SPECS)
    .filter((g) => (scrub(g.triggers[0], { sensitive }).text === g.triggers[0] ? true : (unsafeTrigger++, false)))
    .sort((a, b) => b.tokens - a.tokens || a.error.localeCompare(b.error));

  const tpt = metricValue(loadEvents(wsPath, { since: new Date(since).toISOString() }), 'tokens_per_task', 1);
  const baseline = tpt == null ? 'n/a' : String(Math.round(tpt));
  const proposals = [];
  for (const g of found) {
    const known = listProposals(wsPath).some((p) => readFileSync(p.file, 'utf8').includes(`failure-signature: ${g.hash}`))
      || readEntries(join(wsPath, 'knowledge')).some((e) => Array.isArray(e.triggers) && e.triggers.includes(g.triggers[0]));
    if (known) { proposals.push({ error: g.error, skipped: 'exists' }); continue; }
    const spec = draftConvention(wsPath, g, { sensitive, baseline, days, now });
    proposals.push(dryRun ? { error: g.error, title: spec.title, dry_run: true } : { error: g.error, ...writeProposal(wsPath, spec) });
  }
  return { files_scanned: files, days, groups: found.map(({ hash, unattr, ...g }) => g), proposals, unattributed, unsafe_trigger: unsafeTrigger };
}

export async function mine(wsPath, { days = 14, limit = 200, dryRun = false, dir, skills = pluginSkills(), now = Date.now() } = {}) {
  const roots = [wsPath, ...folderPaths(wsPath)].map(normPath);
  const since = now - days * 864e5;
  const files = candidateFiles(roots, { dir, since, limit });
  const sessions = [];
  for (const f of files) {
    const r = await readTranscript(f.file, { accept: (cwd) => roots.some((root) => isInside(cwd, root)) });
    if (!r.skipped && r.cwd != null && r.tokens.length) sessions.push({ session: f.session, tokens: r.tokens });
  }
  const all = findPatterns(sessions, { skills });
  const top = distinct(all, 10);
  const report = (p) => ({ tokens: p.tokens, sessions: p.sessions.length, length: p.length, score: p.score, examples: p.sessions.slice(0, 5).map(shortId) });

  const events = loadEvents(wsPath, { since: new Date(since).toISOString() });
  const tpt = metricValue(events, 'tokens_per_task', 1);
  const baseline = tpt == null ? 'n/a' : String(Math.round(tpt));
  const sensitive = readSensitive(wsPath);
  const existing = new Set(listProposals(wsPath).map((p) => p.target));
  const proposals = [];
  for (const p of top.slice(0, TOP)) {
    const spec = draftSkill(p, { sensitive, baseline, days });
    if (existing.has(spec.target)) { proposals.push({ target: spec.target, skipped: 'exists' }); continue; }
    proposals.push(dryRun ? { target: spec.target, title: spec.title, dry_run: true } : { target: spec.target, ...writeProposal(wsPath, spec) });
  }
  return { files_scanned: files.length, sessions: sessions.length, candidates: all.length, patterns: top.map(report), proposals, skill_candidates: skillCandidates(wsPath, { skills }) };
}
