import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { frontmatter } from './specdoc.mjs';
import { computeSignals, loadEvents } from './signals.mjs';
import { residualRisk, scrub } from './scrub.mjs';
import { loadEnv } from './env.mjs';
import { notify } from './notify.mjs';
import { checkState, gh, prState } from './pr.mjs';
import { addOrMerge } from './kb-promote.mjs';
import { cxHome, isInside, normPath } from './paths.mjs';
import { discardBackup, finishBackup, findBackupRoot, revertBackup, rootFor, startBackup } from './backup.mjs';

export const KINDS = ['knowledge', 'convention', 'threshold', 'skill', 'agent', 'hook', 'mod', 'template', 'setting'];
export const STATUSES = ['open', 'applied', 'reverted', 'held', 'rejected'];

export const COMPONENTS = ['system-prompt', 'guardrails', 'memory', 'tool-guidance', 'subagents', 'skills', 'scripts', 'plugins'];
export const SCOPES = ['invariant', 'domain'];

export function requireClassification(spec) {
  if (!COMPONENTS.includes(spec?.component)) throw new Error(`bad or missing component: ${spec?.component ?? ''} (${COMPONENTS.join('|')})`);
  if (!SCOPES.includes(spec?.scope)) throw new Error(`bad or missing scope: ${spec?.scope ?? ''} (${SCOPES.join('|')})`);
}

const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'change';
const one = (v) => String(v).replace(/\s*\r?\n\s*/g, ' ').trim();

export function listProposals(wsPath) {
  const dir = join(wsPath, 'proposals');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => ({ f, m: /^P(\d+)-.+\.md$/.exec(f) }))
    .filter((x) => x.m)
    .map(({ f, m }) => ({ n: Number(m[1]), file: join(dir, f), ...frontmatter(readFileSync(join(dir, f), 'utf8')) }))
    .sort((a, b) => a.n - b.n);
}

export function openProposals(wsPath) {
  const state = (p) => (p.status === 'open' ? 'open' : p.status !== 'applied' ? null : p.watch === 'regressed' ? 'regressed' : p.watch === 'revert_pr' ? 'revert' : null);
  return listProposals(wsPath).filter((p) => state(p)).map((p) => {
    let title = p.id;
    let at = null;
    try {
      title = /^# (.+)$/m.exec(readFileSync(p.file, 'utf8'))?.[1].trim() || p.id;
      at = statSync(p.file).mtime.toISOString();
    } catch { }
    return { id: p.id, title, file: p.file, at, state: state(p), metric: p.metric ?? null, ...(p.revert_pr ? { pr: p.revert_pr } : {}), ...(p.revert_blocked ? { blocked: p.revert_blocked } : {}) };
  });
}

export function writeProposal(wsPath, spec) {
  for (const k of ['title', 'kind', 'target', 'metric', 'baseline', 'expected', 'diff']) {
    if (spec?.[k] == null || spec[k] === '') throw new Error(`missing field: ${k}`);
  }
  if (!KINDS.includes(spec.kind)) throw new Error(`bad kind: ${spec.kind} (${KINDS.join('|')})`);
  const status = spec.status ?? 'open';
  if (!STATUSES.includes(status)) throw new Error(`bad status: ${status}`);
  const evidence = Array.isArray(spec.evidence) ? spec.evidence : [];
  const dir = join(wsPath, 'proposals');
  mkdirSync(dir, { recursive: true });
  const n = Math.max(0, ...listProposals(wsPath).map((p) => p.n)) + 1;
  const id = `P${n}`;
  const file = join(dir, `${id}-${slugify(spec.title)}.md`);
  const text = [
    '---',
    `id: ${id}`,
    `kind: ${spec.kind}`,
    `target: ${one(spec.target)}`,
    ...(spec.component ? [`component: ${one(spec.component)}`] : []),
    ...(spec.scope ? [`scope: ${one(spec.scope)}`] : []),
    `status: ${status}`,
    `metric: ${one(spec.metric)}`,
    `baseline: ${one(spec.baseline)}`,
    `expected: ${one(spec.expected)}`,
    ...(spec.repo ? [`repo: ${one(spec.repo)}`] : []),
    ...(spec.flow ? [`flow: ${one(spec.flow)}`] : []),
    '---',
    '',
    `# ${one(spec.title)}`,
    '',
    '## Evidence',
    ...(evidence.length ? evidence.map((e) => `- ${one(e)}`) : ['- (none)']),
    '',
    '## Change',
    '```diff',
    String(spec.diff).replace(/\s+$/, ''),
    '```',
    '',
  ].join('\n');
  writeFileSync(file, text);
  return { id, file };
}


const NEEDS_EVAL = new Set(['skill', 'agent', 'hook', 'mod', 'template', 'setting']);
const SENSITIVE_CATS = ['customers', 'contacts', 'hosts', 'terms'];
const REGRESSION = 0.1;

const git = (cwd, args, input) => {
  const r = spawnSync('git', args, { cwd, input, encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout ?? '').trimEnd(), err: ((r.stderr ?? '').trim() || r.error?.message || '').split('\n')[0] };
};
const byTs = (a, b) => Date.parse(a.ts) - Date.parse(b.ts);

export function getProposal(wsPath, ref) {
  const n = Number(String(ref ?? '').replace(/^P/i, ''));
  const p = listProposals(wsPath).find((x) => x.n === n);
  if (!p) throw new Error(`proposal not found: ${ref}`);
  const text = readFileSync(p.file, 'utf8');
  const start = text.indexOf('```diff\n', text.indexOf('## Change'));
  const end = text.lastIndexOf('\n```');
  if (start < 0 || end < start) throw new Error(`${p.id}: no diff block`);
  return { ...p, text, title: /^# (.+)$/m.exec(text)?.[1].trim() ?? p.id, diff: text.slice(start + 8, end) + '\n' };
}

export function setFields(file, fields) {
  const text = readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  let lines = m[1].split(/\r?\n/);
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const i = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (v === null) {
      if (i >= 0) lines = lines.filter((_, j) => j !== i);
    } else if (i >= 0) lines[i] = `${k}: ${one(v)}`;
    else lines.push(`${k}: ${one(v)}`);
  }
  writeFileSync(file, `---\n${lines.join('\n')}\n---${text.slice(m[0].length)}`);
}

function resolveRepo(p, repo) {
  let dir = repo || p.repo;
  if (!dir && isAbsolute(String(p.target))) {
    dir = dirname(p.target);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  }
  if (!dir) throw new Error(`${p.id}: target repo unknown (set repo in the proposal or pass --repo)`);
  const r = git(dir, ['rev-parse', '--show-toplevel']);
  if (!r.ok) {
    if (!existsSync(dir)) throw new Error(`${p.id}: target dir not found: ${dir}`);
    return normPath(resolve(dir));
  }
  return normPath(r.out);
}

const MIN_CALLS = 200;
const Z_WORSE = 1.65;
const isCall = (e) => e.type == null && !!e.point && typeof e.escalated === 'boolean';
const isEscalations = (metric) => String(metric).trim() === 'escalations';
function callCounts(events) {
  const calls = events.filter(isCall);
  return { calls: calls.length, escalated: calls.filter((e) => e.escalated).length };
}
export function twoProportionZ(x1, n1, x2, n2) {
  const p = (x1 + x2) / (n1 + n2);
  if (!(p > 0 && p < 1)) return 0;
  return (x2 / n2 - x1 / n1) / Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
}

const PER_RUN = ['retries', 'user_overrides', 'stalls', 'driver_caps'];
export function metricValue(events, metric, runs) {
  const name = String(metric).trim();
  if (name === 'escalations') {
    const c = callCounts(events);
    return c.calls ? c.escalated / c.calls : null;
  }
  const s = computeSignals(events);
  if (name === 'tokens_per_task') {
    const rows = Object.values(s.tokens_per_task_by_tier);
    const tasks = rows.reduce((a, r) => a + r.tasks, 0);
    return tasks ? rows.reduce((a, r) => a + r.total_tokens, 0) / tasks : null;
  }
  if (name === 'capacity_error') return s.capacity_error.mean_abs_rel;
  if (name === 'guard_asks') return Object.values(s.guard_asks_by_rule).reduce((a, b) => a + b, 0) / runs;
  if (name.startsWith('guard_asks.')) return (s.guard_asks_by_rule[name.slice(11)] ?? 0) / runs;
  const d = /^decision\.([a-z]+\.[a-z]+)\.(settled_share|shadow_agreement|settle_rate)$/.exec(name);
  if (d) return s.points?.[d[1]]?.[d[2]] ?? null;
  if (PER_RUN.includes(name)) return s[name] / runs;
  const known = [
    ...PER_RUN, 'escalations', 'tokens_per_task', 'capacity_error', 'guard_asks[.<rule>]',
    'decision.<point>.<settled_share|shadow_agreement|settle_rate>',
  ];
  throw new Error(`unknown metric: ${name} (${known.join('|')})`);
}

const inFlow = (e, flow) => !flow || e.flow == null || e.flow === flow;
const isRun = (e) => e.type === 'task.end';

function flowEvents(wsPath, flow) {
  return loadEvents(wsPath).filter((e) => !Number.isNaN(Date.parse(e.ts)) && inFlow(e, flow)).sort(byTs);
}

function measureBaseline(wsPath, p, at, n) {
  const before = flowEvents(wsPath, p.flow).filter((e) => Date.parse(e.ts) < Date.parse(at));
  const runs = before.filter(isRun).slice(-n);
  if (runs.length) {
    const from = Date.parse(runs[0].ts);
    return metricValue(before.filter((e) => Date.parse(e.ts) >= from), p.metric, runs.length);
  }
  metricValue([], p.metric, 1);
  const m = /^\s*([\d.]+)\s*(?:\/\s*([\d.]+))?\s*$/.exec(String(p.baseline));
  return m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : null;
}

function escalationBaseline(wsPath, p, at, n) {
  const before = flowEvents(wsPath, p.flow).filter((e) => Date.parse(e.ts) < Date.parse(at));
  const calls = before.filter(isCall);
  if (calls.length < MIN_CALLS) return { baseline: null };
  const run = before.filter(isRun).slice(-n)[0];
  const from = Math.min(Date.parse(calls.at(-MIN_CALLS).ts), run ? Date.parse(run.ts) : Infinity);
  const c = callCounts(before.filter((e) => Date.parse(e.ts) >= from));
  return { baseline: c.escalated / c.calls, baseline_calls: c.calls, baseline_escalated: c.escalated };
}

function readSensitive(wsPath) {
  try {
    return JSON.parse(readFileSync(join(wsPath, 'sensitive.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function scrubGate(text, sensitive) {
  const { counts } = scrub(text, { sensitive });
  return [...new Set([...SENSITIVE_CATS.filter((k) => counts[k] > 0), ...residualRisk(text)])];
}

function npmTest({ repo }) {
  const r = spawnSync('npm test', { cwd: repo, shell: true, encoding: 'utf8', windowsHide: true, timeout: 30 * 60e3 });
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function pushIfRemote(repo) {
  const remotes = git(repo, ['remote']).out.split(/\s+/).filter(Boolean);
  if (!remotes.length) return { pushed: null };
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  const r = git(repo, ['push', remote, 'HEAD']);
  return r.ok ? { pushed: remote } : { pushed: null, push_error: r.err };
}

const isWorkspaceTarget = (repo, wsPath) => isInside(repo, wsPath) || isInside(repo, cxHome());

const isStrict = (wsPath, deps) => (deps.env ?? loadEnv({ workspace: wsPath }).values).CX_EGRESS === 'strict';
const lastLine = (s) => String(s ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 200) ?? '';

export function applyProposal(wsPath, ref, { repo: repoOpt, runs = 5 } = {}, deps = {}) {
  const p = getProposal(wsPath, ref);
  if (!['open', 'held'].includes(p.status)) throw new Error(`${p.id} is ${p.status}; only open or held proposals apply`);
  const repo = resolveRepo(p, repoOpt);
  const now = deps.now?.() ?? new Date().toISOString();
  const esc = isEscalations(p.metric) ? escalationBaseline(wsPath, p, now, Number(runs)) : null;
  const baseline = esc ? esc.baseline : measureBaseline(wsPath, p, now, Number(runs));
  const hold = (reason) => {
    setFields(p.file, { status: 'held', held_reason: reason });
    return { id: p.id, status: 'held', reason, repo };
  };

  const strict = isStrict(wsPath, deps);
  if (strict) {
    const reasons = scrubGate(p.text.replace(/^repo:.*$/m, ''), readSensitive(wsPath));
    if (reasons.length) return hold(`scrub: ${reasons.join(', ')}`);
  }

  const check = git(repo, ['apply', '--check', '-'], p.diff);
  if (!check.ok) return hold(`git apply --check failed: ${check.err}`);
  const files = git(repo, ['apply', '--numstat', '-'], p.diff).out.split('\n').filter(Boolean)
    .map((l) => l.split('\t').slice(2).join('\t').replace(/^"(.*)"$/, '$1'));
  const isGit = git(repo, ['rev-parse', '--is-inside-work-tree']).ok;
  const canCommit = isGit && !isWorkspaceTarget(repo, wsPath);
  const dirty = isGit ? git(repo, ['status', '--porcelain', '--', ...files]).out : '';
  if (dirty) return hold(`target files have local changes: ${dirty.split('\n').map((l) => l.slice(3)).join(', ')}`);
  const tracked = isGit ? files.filter((f) => git(repo, ['cat-file', '-e', `HEAD:${f}`]).ok) : [];
  const existed = files.filter((f) => tracked.includes(f) || existsSync(join(repo, f)));
  const created = files.filter((f) => !existed.includes(f));
  const backup = new Map(existed.filter((f) => !tracked.includes(f)).map((f) => [f, readFileSync(join(repo, f))]));
  const bkRoot = isWorkspaceTarget(repo, wsPath) ? rootFor(repo, wsPath) : null;
  const fileBackup = bkRoot ? startBackup(bkRoot, files.map((f) => join(repo, f)), { source: `proposal:${p.id}` }) : null;
  const rollback = () => {
    if (fileBackup) discardBackup(fileBackup);
    for (const [f, buf] of backup) writeFileSync(join(repo, f), buf);
    if (tracked.length) git(repo, ['checkout', 'HEAD', '--', ...tracked]);
    if (isGit && created.length) git(repo, ['reset', '-q', '--', ...created]);
    for (const f of created) rmSync(join(repo, f), { force: true });
  };

  const evaluated = NEEDS_EVAL.has(p.kind) && !(p.kind === 'setting' && isWorkspaceTarget(repo, wsPath));
  let sha = null;
  let backupId = null;
  try {
    const applied = git(repo, [...(isWorkspaceTarget(repo, wsPath) ? ['-c', 'core.autocrlf=false'] : []), 'apply', '-'], p.diff);
    if (!applied.ok) {
      rollback();
      return hold(`git apply failed: ${applied.err}`);
    }
    if (evaluated) {
      const ev = (deps.evalRunner ?? npmTest)({ repo, proposal: p, files });
      if (!ev?.ok) {
        rollback();
        return hold(`eval failed: ${lastLine(ev?.output) || 'no output'}`);
      }
    }
    if (canCommit) {
      const add = git(repo, ['add', '-A', '--', ...files]);
      const commit = add.ok ? git(repo, ['commit', '-q', '-m', `evolve: ${p.title} [${p.id}]`, '--', ...files]) : add;
      if (!commit.ok) {
        rollback();
        return hold(`commit failed: ${commit.err}`);
      }
      sha = git(repo, ['rev-parse', 'HEAD']).out;
    }
    if (fileBackup) backupId = finishBackup(fileBackup).id;
  } catch (e) {
    rollback();
    throw e;
  }
  const push = strict && canCommit ? pushIfRemote(repo) : { pushed: null };
  setFields(p.file, {
    status: 'applied', held_reason: null, repo, applied_commit: sha, applied_at: now,
    baseline: esc ? (baseline ?? '') : (baseline ?? p.baseline), runs_seen: 0, watch_runs: Number(runs), backup: backupId,
    ...(esc ? { baseline_calls: esc.baseline_calls ?? null, baseline_escalated: esc.baseline_escalated ?? null } : {}),
  });
  return {
    id: p.id, status: 'applied', repo, applied_commit: sha, committed: canCommit, files, baseline,
    ...(esc?.baseline_calls ? { baseline_calls: esc.baseline_calls, baseline_escalated: esc.baseline_escalated } : {}),
    eval: evaluated, backup: backupId, ...push,
  };
}

export function watchProposal(wsPath, ref, { repo: repoOpt, runs, revert = true } = {}, deps = {}) {
  const p = getProposal(wsPath, ref);
  if (p.status !== 'applied') return { id: p.id, status: p.status, state: 'skipped' };
  if (p.watch === 'revert_pr') return revertPrOutcome(wsPath, p, deps);
  const n = Number(runs ?? p.watch_runs ?? 5);
  const after = flowEvents(wsPath, p.flow).filter((e) => Date.parse(e.ts) > Date.parse(p.applied_at));
  const seen = after.filter(isRun);
  const esc = isEscalations(p.metric);
  if (esc && !(Number(p.baseline_calls) > 0)) {
    setFields(p.file, { runs_seen: Math.min(seen.length, n) });
    return { id: p.id, status: 'applied', state: 'no_baseline', runs_seen: Math.min(seen.length, n), measured: null, baseline: p.baseline };
  }
  const callsAfter = esc ? after.filter(isCall) : [];
  if (seen.length < n || (esc && callsAfter.length < MIN_CALLS)) {
    setFields(p.file, { runs_seen: seen.length });
    return { id: p.id, status: 'applied', state: 'watching', runs_seen: seen.length, runs_needed: n, ...(esc ? { calls_seen: callsAfter.length, calls_needed: MIN_CALLS } : {}) };
  }
  let until = Date.parse(seen[n - 1].ts);
  if (esc) until = Math.max(until, Date.parse(callsAfter[MIN_CALLS - 1].ts));
  const win = after.filter((e) => Date.parse(e.ts) <= until);
  const measured = metricValue(win, p.metric, n);
  const baseline = Number(p.baseline);
  if (measured == null || !Number.isFinite(baseline)) {
    setFields(p.file, { runs_seen: n });
    return { id: p.id, status: 'applied', state: 'no_baseline', runs_seen: n, measured, baseline: p.baseline };
  }
  const name = String(p.metric).trim();
  if ((PER_RUN.includes(name) || name.startsWith('guard_asks')) && baseline === 0 && measured === 0) {
    setFields(p.file, { runs_seen: n, measured, watch: 'unmeasured' });
    return { id: p.id, status: 'applied', state: 'unmeasured', runs_seen: n, baseline, measured };
  }
  let significant = true;
  if (esc) {
    const c = callCounts(win);
    const z = twoProportionZ(Number(p.baseline_escalated), Number(p.baseline_calls), c.escalated, c.calls);
    setFields(p.file, { measured_calls: c.calls, measured_escalated: c.escalated, z: Math.round(z * 1000) / 1000 });
    significant = z >= Z_WORSE;
  }
  if (measured <= baseline * (1 + REGRESSION) + 1e-9 || !significant) {
    setFields(p.file, { runs_seen: n, measured, watch: 'kept' });
    return { id: p.id, status: 'applied', state: 'kept', runs_seen: n, baseline, measured };
  }
  if (revert === false || revert === 'pr') {
    setFields(p.file, { runs_seen: n, measured, watch: 'regressed' });
    const pr = revert === 'pr' ? revertProposalByPr(wsPath, ref, { repo: repoOpt }, deps) : null;
    if (pr?.state === 'revert_pr') return { id: p.id, status: 'applied', state: 'revert_pr', runs_seen: n, baseline, measured, pr: pr.pr, notified: pr.notified };
    if (pr?.state === 'revert_failed') setFields(p.file, { watch: 'regressed' });
    const note = notify('evolve.regressed', {
      title: `CX evolve: ${p.id} made ${p.metric} worse`,
      body: `${p.title}: ${p.metric} ${baseline} -> ${measured}. Not reverted${pr ? ` (no pull request: ${pr.error})` : ''}: run cx-evolve watch ${p.id} to revert it.`,
      workspace: wsPath,
    }, deps.notify);
    return { id: p.id, status: 'applied', state: 'regressed', runs_seen: n, baseline, measured, notified: !!note.ledger, ...(pr ? { revert: pr.state, error: pr.error } : {}) };
  }

  let revertSha = null;
  let push = { pushed: null };
  if (p.applied_commit) {
    setFields(p.file, { runs_seen: n, measured });
    const pr = revertProposalByPr(wsPath, ref, { repo: repoOpt }, deps);
    if (pr.state === 'revert_pr') return { id: p.id, status: 'applied', state: 'revert_pr', runs_seen: n, baseline, measured, pr: pr.pr, notified: pr.notified };
    if (pr.state === 'revert_failed') return { id: p.id, status: 'applied', state: 'revert_failed', error: pr.error, baseline, measured };
  }
  if (p.applied_commit) {
    const repo = resolveRepo(p, repoOpt);
    const rv = git(repo, ['revert', '--no-edit', p.applied_commit]);
    if (!rv.ok) {
      git(repo, ['revert', '--abort']);
      setFields(p.file, { runs_seen: n, measured, watch: 'revert_failed' });
      return { id: p.id, status: 'applied', state: 'revert_failed', error: rv.err, baseline, measured };
    }
    revertSha = git(repo, ['rev-parse', 'HEAD']).out;
    push = isStrict(wsPath, deps) ? pushIfRemote(repo) : { pushed: null };
  } else if (p.backup) {
    const root = findBackupRoot(p.backup, [wsPath, cxHome()]);
    const rb = root ? revertBackup(root, p.backup) : { ok: false, error: `backup not found: ${p.backup}` };
    if (!rb.ok) {
      setFields(p.file, { runs_seen: n, measured, watch: 'revert_failed' });
      return { id: p.id, status: 'applied', state: 'revert_failed', error: rb.error, ...(rb.changed ? { changed: rb.changed } : {}), baseline, measured };
    }
  } else {
    setFields(p.file, { runs_seen: n, measured, watch: 'revert_skipped' });
    return { id: p.id, status: 'applied', state: 'revert_skipped', error: 'no commit or backup to revert', baseline, measured };
  }
  const undo = revertSha ? { reverted_commit: revertSha } : { reverted_backup: p.backup };
  return { ...recordReverted(wsPath, p, { n, baseline, measured, undo, how: revertSha ? `in ${revertSha}` : `from backup ${p.backup}` }, deps), ...push };
}

function recordReverted(wsPath, p, { n, baseline, measured, undo, how }, deps) {
  setFields(p.file, { status: 'reverted', runs_seen: n, measured, ...undo });
  const lesson = addOrMerge({
    dir: join(wsPath, 'knowledge'),
    entry: {
      type: 'lesson', tier: 'workspace', source: `proposal:${p.id}`,
      title: `Evolve ${p.id} regressed ${p.metric}: ${p.title}`,
      body: `${p.kind} change "${p.title}" (${p.target}) applied in ${p.applied_commit ?? `backup ${p.backup}`} `
        + `worsened ${p.metric} from ${baseline} to ${measured} over ${n} runs (more than ${REGRESSION * 100}% worse). `
        + `Reverted ${how}. Do not re-propose it without new evidence.`,
    },
  });
  const note = notify('evolve.reverted', {
    title: `CX evolve: reverted ${p.id}`,
    body: `${p.title}: ${p.metric} ${baseline} -> ${measured}`,
    workspace: wsPath,
  }, deps.notify);
  return { id: p.id, status: 'reverted', state: 'reverted', baseline, measured, ...undo, lesson: lesson.ref, notified: !!note.ledger };
}


function baseBranch(repo) {
  const own = git(repo, ['config', '--get', 'cx.baseBranch']);
  if (own.ok && own.out) return own.out;
  const def = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  return def.ok && def.out ? def.out.replace(/^origin\//, '') : null;
}

export function revertProposalByPr(wsPath, ref, { repo: repoOpt } = {}, deps = {}) {
  const p = getProposal(wsPath, ref);
  if (p.status !== 'applied') return { id: p.id, status: p.status, state: 'skipped' };
  if (p.revert_pr) return { id: p.id, status: 'applied', state: 'revert_pr', pr: p.revert_pr };
  if (!p.applied_commit) return { id: p.id, status: 'applied', state: 'revert_skipped', error: 'no commit to revert' };
  const repo = resolveRepo(p, repoOpt);
  if (!git(repo, ['remote']).out.split(/\s+/).includes('origin')) return { id: p.id, status: 'applied', state: 'no_remote', error: 'the repo has no remote origin' };
  const base = baseBranch(repo);
  if (!base) return { id: p.id, status: 'applied', state: 'no_remote', error: 'the work branch of origin is unknown (git config cx.baseBranch)' };
  const fetched = git(repo, ['fetch', '-q', 'origin', base]);
  if (!fetched.ok) return { id: p.id, status: 'applied', state: 'revert_failed', error: `git fetch origin ${base}: ${fetched.err}` };
  let commit = p.applied_commit;
  if (!git(repo, ['merge-base', '--is-ancestor', commit, `origin/${base}`]).ok) {
    const subject = git(repo, ['log', '-1', '--format=%s', commit]).out;
    const since = Date.parse(p.applied_at);
    const found = [];
    if (subject) {
      const bound = since ? [`--since=${new Date(since - 864e5).toISOString()}`] : ['-n', '500'];
      const log = git(repo, ['log', `origin/${base}`, ...bound, '--format=%H%x09%s']);
      for (const line of log.ok ? log.out.split('\n') : []) {
        const [sha, ...rest] = line.split('\t');
        const s = rest.join('\t');
        if (sha && s.startsWith(subject) && (s.length === subject.length || /^ \(#\d+\)$/.test(s.slice(subject.length)))) found.push(sha);
      }
    }
    if (found.length !== 1) {
      const count = found.length > 1 ? ` (${found.length} commits there start with its subject)` : '';
      return { id: p.id, status: 'applied', state: 'not_on_base', error: `commit ${commit} of ${p.id} is not on origin/${base}${count}` };
    }
    setFields(p.file, { applied_commit: found[0], applied_commit_was: commit });
    commit = found[0];
  }
  const branch = `cx/revert-${p.id}`;
  const tmp = mkdtempSync(join(tmpdir(), 'cx-revert-'));
  const tree = join(tmp, 'tree');
  const failed = (error) => {
    setFields(p.file, { watch: 'revert_failed' });
    return { id: p.id, status: 'applied', state: 'revert_failed', error };
  };
  try {
    const added = git(repo, ['worktree', 'add', '-q', '-b', branch, tree, `origin/${base}`]);
    if (!added.ok) return failed(`git worktree add: ${added.err}`);
    const rv = git(tree, ['-c', 'user.name=cx-evolve', '-c', 'user.email=cx-evolve@localhost', 'revert', '--no-edit', commit]);
    if (!rv.ok) return failed(`git revert ${commit}: ${rv.err}`);
    const pushed = git(tree, ['push', '-q', '-u', 'origin', branch]);
    if (!pushed.ok) return failed(`git push origin ${branch}: ${pushed.err}`);
    const bodyFile = join(tmp, 'body.md');
    writeFileSync(bodyFile, [
      `Reverts the change of proposal ${p.id} (${p.kind}, ${p.target}), commit ${commit}.`, '',
      `After it was applied, \`${p.metric}\` went from ${p.baseline} to ${p.measured ?? 'a worse value'} `
        + `over ${p.runs_seen ?? p.watch_runs ?? 'the watched'} runs (more than ${REGRESSION * 100}% worse).`, '',
      'Opened by the harness. The learning schedule merges it into the work branch once its check is green; close it to keep the change.', '',
    ].join('\n'));
    const made = gh(['pr', 'create', '--base', base, '--head', branch, '--title', `Revert ${p.id}: ${p.title}`, '--body-file', bodyFile], tree);
    if (!made.ok) return failed(`gh pr create: ${made.err}`);
    const pr = made.out.split(/\r?\n/).filter(Boolean).pop() || '';
    setFields(p.file, { watch: 'revert_pr', revert_pr: pr });
    const note = notify('evolve.revert_pr', {
      title: `CX evolve: ${p.id} made ${p.metric} worse`,
      body: `${p.title}: ${p.metric} ${p.baseline} -> ${p.measured ?? '?'}. A pull request reverts it: ${pr}. It is merged once its check is green; close it to keep the change.`,
      workspace: wsPath,
    }, deps.notify);
    return { id: p.id, status: 'applied', state: 'revert_pr', pr, branch, base, notified: !!note.ledger };
  } finally {
    git(repo, ['worktree', 'remove', '--force', tree]);
    git(repo, ['branch', '-D', branch]);
    rmSync(tmp, { recursive: true, force: true });
  }
}

function mergeRevertPr(p, repo) {
  const view = gh(['pr', 'view', String(p.revert_pr), '--json', 'state,baseRefName,statusCheckRollup'], repo);
  if (!view.ok) return { waiting: `gh pr view: ${view.err}` };
  let v;
  try { v = JSON.parse(view.out); } catch { return { waiting: 'gh pr view: the answer was not JSON' }; }
  if (v.state === 'MERGED') return { merged: true };
  const base = baseBranch(repo);
  if (!base || v.baseRefName !== base) return { blocked: `the pull request goes into ${v.baseRefName || 'an unknown branch'}, not the work branch ${base || '(unknown)'}` };
  const check = checkState(v.statusCheckRollup);
  if (check.state === 'running') return { waiting: check.detail };
  if (check.state === 'red') return { blocked: check.detail };
  const own = git(repo, ['config', '--get', 'cx.mergeMethod']).out;
  const method = ['squash', 'merge', 'rebase'].includes(own) ? own : 'squash';
  const m = gh(['pr', 'merge', String(p.revert_pr), `--${method}`], repo);
  return m.ok ? { merged: true } : { blocked: `gh pr merge: ${m.err}` };
}

function revertPrOutcome(wsPath, p, deps) {
  const base = { id: p.id, status: 'applied', pr: p.revert_pr, baseline: Number(p.baseline), measured: Number(p.measured) };
  let state = null;
  let repo = null;
  try { repo = resolveRepo(p); state = prState(p.revert_pr, repo); } catch { }
  if (state === 'OPEN') {
    const m = mergeRevertPr(p, repo);
    if (m.merged) state = 'MERGED';
    else if (m.blocked) {
      if (p.revert_blocked !== m.blocked) {
        setFields(p.file, { revert_blocked: m.blocked });
        notify('evolve.revert_blocked', {
          title: `CX evolve: the revert of ${p.id} is not merged`,
          body: `${p.revert_pr}: ${m.blocked}. Fix it and the schedule merges it on a later pass, or close it to keep the change.`,
          workspace: wsPath,
        }, deps.notify);
      }
      return { ...base, state: 'revert_pr', blocked: m.blocked };
    } else {
      if (p.revert_blocked) setFields(p.file, { revert_blocked: null });
      return { ...base, state: 'revert_pr', waiting: m.waiting };
    }
  }
  if (state === 'MERGED') {
    return recordReverted(wsPath, p, {
      n: Number(p.runs_seen ?? p.watch_runs ?? 5),
      baseline: base.baseline,
      measured: base.measured,
      undo: { reverted_pr: p.revert_pr },
      how: `by pull request ${p.revert_pr}`,
    }, deps);
  }
  if (state === 'CLOSED') {
    setFields(p.file, { watch: 'kept', kept_by: 'owner: revert pull request closed' });
    return { ...base, state: 'kept', by: 'owner' };
  }
  return { ...base, state: 'revert_pr' };
}
