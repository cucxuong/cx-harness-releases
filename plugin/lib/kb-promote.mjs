import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PREFIX, TIER_NAMES, readEntries, resolveRef, tiersFor, words, writeEntry } from './knowledge.mjs';
import { append } from './ledger.mjs';
import { cxHome } from './paths.mjs';
import { scrub, residualRisk } from './scrub.mjs';
import { FOLDERS_DIR, listProjects, readFolders, resolveProject } from './project.mjs';

const JACCARD_MIN = 0.6;
const CONF_STEP = 0.1;
const CONF_MAX = 0.95;
const EXTRA_KEYS = ['scrubbed', 'promoted_from'];

const normTitle = (t) => String(t ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function jaccard(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export function isDuplicate(a, b) {
  const ta = normTitle(a.title);
  return (ta && ta === normTitle(b.title)) || jaccard(a.body, b.body) >= JACCARD_MIN;
}

const joinList = (old, add) => {
  const parts = String(old ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of String(add ?? '').split(',').map((s) => s.trim()).filter(Boolean)) if (!parts.includes(p)) parts.push(p);
  return parts.join(', ') || undefined;
};

function readExtras(dir, file) {
  const out = {};
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, file), 'utf8'));
  for (const line of fm ? fm[1].split(/\r?\n/) : []) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv && EXTRA_KEYS.includes(kv[1])) {
      try {
        out[kv[1]] = JSON.parse(kv[2]);
      } catch {
        out[kv[1]] = kv[2].trim();
      }
    }
  }
  return out;
}

function writeWithExtras(dir, entry, extras) {
  const e = writeEntry(dir, entry);
  const keys = EXTRA_KEYS.filter((k) => extras[k] !== undefined);
  if (keys.length) {
    const file = join(dir, e.file);
    const lines = readFileSync(file, 'utf8').split('\n');
    const close = lines.indexOf('---', 1);
    lines.splice(close, 0, ...keys.map((k) => `${k}: ${JSON.stringify(extras[k])}`));
    writeFileSync(file, lines.join('\n'));
  }
  return { ...e, ...extras };
}

export function addOrMerge({ dir, entry }) {
  const tier = entry.tier ?? 'project';
  const extras = Object.fromEntries(EXTRA_KEYS.filter((k) => entry[k] !== undefined).map((k) => [k, entry[k]]));
  const clean = Object.fromEntries(Object.entries(entry).filter(([k]) => !EXTRA_KEYS.includes(k)));
  const dup = readEntries(dir).find((e) => isDuplicate(e, entry));
  if (dup) {
    const { file, ...rest } = dup;
    const old = readExtras(dir, file);
    const merged = { ...old, ...extras };
    if (old.promoted_from && extras.promoted_from) merged.promoted_from = joinList(old.promoted_from, extras.promoted_from);
    const e = writeWithExtras(dir, {
      ...rest,
      tier: dup.tier ?? tier,
      confidence: Math.min(CONF_MAX, Math.round((dup.confidence + CONF_STEP) * 100) / 100),
      source: joinList(dup.source, entry.source),
    }, merged);
    return { action: 'merged', ref: `${PREFIX[e.tier] ?? PREFIX[tier]}:${e.id}`, entry: e };
  }
  const e = writeWithExtras(dir, { ...clean, tier }, extras);
  return { action: 'added', ref: `${PREFIX[tier]}:${e.id}`, entry: e };
}


const subDirs = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name) : []);
const hasDup = (dir, entry) => readEntries(dir).some((e) => isDuplicate(e, entry));

function evidence(entry, to, wsPath, group) {
  if (to === 'global') {
    return listProjects().filter((w) => {
      const p = w.path;
      const dirs = [join(p, 'knowledge'),
        ...subDirs(join(p, 'groups')).map((g) => join(p, 'groups', g, 'knowledge')),
        ...subDirs(join(p, FOLDERS_DIR)).map((n) => join(p, FOLDERS_DIR, n, 'knowledge'))];
      return dirs.some((d) => hasDup(d, entry));
    }).length;
  }
  let names = subDirs(join(wsPath, FOLDERS_DIR));
  if (to === 'group') {
    const inGroup = new Set(readFolders(wsPath).filter((i) => i.group === group).map((i) => i.name));
    names = names.filter((n) => inGroup.has(n));
  }
  return names.filter((n) => hasDup(join(wsPath, FOLDERS_DIR, n, 'knowledge'), entry)).length;
}

function readSensitive(wsPath) {
  try {
    return JSON.parse(readFileSync(join(wsPath, 'sensitive.json'), 'utf8'));
  } catch {
    return {};
  }
}

function scrubGate(entry, sensitive) {
  const text = [entry.title, entry.body, entry.source ?? '', JSON.stringify(entry.applies_to ?? {})].join('\n');
  const { counts } = scrub(text, { sensitive });
  const hits = ['customers', 'contacts', 'hosts', 'terms'].filter((k) => counts[k] > 0);
  return [...hits, ...residualRisk(text)];
}

export function promote({ ref, to, cwd, sessionId } = {}) {
  const ws = resolveProject({ cwd, sessionId });
  const ledgerFile = join(ws?.path ?? cxHome(), 'ledger', 'knowledge.jsonl');
  const done = (res) => {
    append(ledgerFile, { type: 'kb.promote', from: ref, to, ok: res.ok, ...(res.ref ? { ref: res.ref } : {}), ...(res.reason ? { reason: res.reason } : {}) });
    return res;
  };
  if (!['group', 'workspace', 'global'].includes(to)) return { ok: false, reason: `bad target tier: ${to}` };
  const tiers = tiersFor({ cwd, sessionId });
  const r = resolveRef(ref, tiers);
  if (!r) return { ok: false, reason: `ref not resolvable here: ${ref}` };
  const entry = readEntries(r.dir).find((e) => e.id === r.id);
  if (!entry) return { ok: false, reason: `not found: ${ref}` };
  if (TIER_NAMES.indexOf(to) <= TIER_NAMES.indexOf(r.tier)) return { ok: false, reason: `${to} is not above ${r.tier}` };
  const target = tiers.find((t) => t.tier === to);
  if (!target || !ws) return { ok: false, reason: `tier not available here: ${to}` };

  const group = to === 'group' ? target.dir.split(/[\\/]/).at(-2) : undefined;
  const n = evidence(entry, to, ws.path, group);
  const need = 2;
  if (n < need) return done({ ok: false, reason: `evidence: found in ${n} ${to === 'global' ? 'workspace(s)' : 'project(s)'}, need ${need}` });

  const risks = to === 'group'
    ? residualRisk([entry.title, entry.body].join('\n'))
    : scrubGate(entry, readSensitive(ws.path));
  if (risks.length) return done({ ok: false, reason: `scrub: ${risks.join(', ')}` });

  const res = addOrMerge({
    dir: target.dir,
    entry: {
      type: entry.type, tier: to, title: entry.title, body: entry.body, applies_to: entry.applies_to,
      confidence: entry.confidence, source: entry.source, supersedes: [],
      ...(to !== 'group' && { scrubbed: true }), promoted_from: `${ws.name}/${ref}`,
    },
  });
  return done({ ok: true, ref: res.ref, action: res.action, evidence: n });
}


function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

const list = (v) => {
  if (v === undefined) return [];
  try {
    const j = JSON.parse(v);
    if (Array.isArray(j)) return j.map(String);
  } catch {}
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
};

function exec(cmd, pos, flags) {
  const cwd = flags.cwd ?? process.cwd();
  const sessionId = flags.session ?? process.env.CLAUDE_CODE_SESSION_ID;
  if (cmd === 'add') {
    if (!flags.title || !flags.body) {
      return {
        ok: false,
        error: 'usage: add --title <t> --body <b> [--tier project|group|workspace|global] [--type lesson|fact|rule|pattern] '
          + '[--stack a,b] [--paths a,b] [--cc-version <range>] [--confidence 0.5] [--source <s>] [--supersedes K1,K2]',
      };
    }
    const tiers = tiersFor({ cwd, sessionId });
    const t = flags.tier ? tiers.find((x) => x.tier === flags.tier) : tiers[0];
    if (!t) return { ok: false, error: `tier not available here: ${flags.tier} (${tiers.map((x) => x.tier).join('|')})` };
    const type = flags.type ?? 'lesson';
    if (!['lesson', 'fact', 'rule', 'pattern'].includes(type)) return { ok: false, error: `bad type: ${type}` };
    const applies_to = {};
    if (flags.stack) applies_to.stack = list(flags.stack);
    if (flags.paths) applies_to.paths = list(flags.paths);
    if (flags['cc-version']) applies_to.cc_version = flags['cc-version'];
    const { action, ref, entry: e } = addOrMerge({
      dir: t.dir,
      entry: {
        type, tier: t.tier, title: flags.title, body: flags.body, applies_to,
        confidence: flags.confidence === undefined ? 0.5 : Number(flags.confidence),
        source: flags.source, supersedes: list(flags.supersedes),
      },
    });
    return { ok: true, action, ref, id: e.id, tier: e.tier, title: e.title, confidence: e.confidence, file: e.file };
  }
  if (cmd === 'promote') {
    if (!pos[0] || !flags.to) return { ok: false, error: 'usage: promote <ref> --to group|workspace|global' };
    return promote({ ref: pos[0], to: flags.to, cwd, sessionId });
  }
  return { ok: false, error: 'usage: add|promote' };
}

export function run(argv) {
  const [cmd, ...rest] = argv;
  const { pos, flags } = parseArgs(rest);
  let res;
  try {
    res = exec(cmd, pos, flags);
  } catch (err) {
    res = { ok: false, error: String(err?.message ?? err) };
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  return res.ok ? 0 : 1;
}
