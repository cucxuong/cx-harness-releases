import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { discardBackup, finishBackup, startBackup } from './backup.mjs';
import { decide, resolve as resolveDecision } from './decide.mjs';
import { PREFIX, deleteEntry, readEntries, rebuildIndex, supersededMap, tiersFor, writeEntry } from './knowledge.mjs';

const DAY = 86400000;
const STALE_DAYS = 60;
const STALE_HITS = 3;

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const isGitRepo = (dir) => !!dir && existsSync(dir) && git(dir, ['rev-parse', '--is-inside-work-tree']).stdout?.trim() === 'true';

function staticPart(p) {
  const s = String(p).replace(/\\/g, '/');
  const i = s.search(/[*?[]/);
  return i < 0 ? s : s.slice(0, i).replace(/[^/]*$/, '').replace(/\/$/, '');
}

function missingPaths(e, projectRoot) {
  return (e.applies_to?.paths ?? []).filter((p) => {
    const sp = staticPart(p);
    return sp !== '' && !existsSync(join(projectRoot, sp));
  });
}

function missingSymbols(e, projectRoot) {
  const syms = new Set();
  for (const m of String(e.body).matchAll(/`([^`\n]+)`/g)) {
    const s = m[1].trim();
    if (s.length >= 4 && /^[A-Za-z_$][\w$]*$/.test(s)) syms.add(s);
  }
  return [...syms].filter((s) => git(projectRoot, ['grep', '-F', '-q', '--untracked', '-e', s]).status === 1);
}

export function planDerot({ tiers, now = Date.now(), projectRoot }) {
  const repo = projectRoot && isGitRepo(projectRoot);
  const plan = [];
  for (const t of tiers) {
    const entries = readEntries(t.dir);
    const superseded = supersededMap(entries);
    for (const e of entries) {
      const base = { ref: `${PREFIX[t.tier]}:${e.id}`, tier: t.tier, dir: t.dir, id: e.id };
      const last = Date.parse(e.last_used || e.created || '');
      if (superseded.has(e.id)) {
        plan.push({ ...base, action: 'delete', reason: `superseded by ${superseded.get(e.id)}` });
        continue;
      }
      if (Number.isFinite(last) && now - last > STALE_DAYS * DAY && e.hits < STALE_HITS) {
        plan.push({ ...base, action: 'delete', reason: `stale: unused ${Math.floor((now - last) / DAY)} days, hits ${e.hits}` });
        continue;
      }
      if (projectRoot) {
        const why = [];
        const mp = missingPaths(e, projectRoot);
        if (mp.length) why.push(`missing paths ${mp.join(',')}`);
        if (repo) {
          const ms = missingSymbols(e, projectRoot);
          if (ms.length) why.push(`missing symbols ${ms.join(',')}`);
        }
        if (why.length) {
          const confidence = Math.round(e.confidence * 50) / 100;
          plan.push(
            confidence < 0.1
              ? { ...base, action: 'delete', reason: `invalid: ${why.join('; ')}` }
              : { ...base, action: 'update', reason: `invalid: ${why.join('; ')}`, patch: { confidence } },
          );
        }
      }
    }
  }
  return plan;
}

const rootOf = (a) => (a.tier === 'project' || a.tier === 'group' ? resolve(a.dir, '..', '..', '..') : dirname(a.dir));

export function applyDerot(plan) {
  const touched = new Map();
  for (const a of plan) {
    const root = rootOf(a);
    const e = readEntries(a.dir).find((x) => x.id === a.id);
    if (!touched.has(root)) touched.set(root, []);
    touched.get(root).push(...(e ? [join(a.dir, e.file)] : []), join(a.dir, 'INDEX.md'));
  }
  const backups = [];
  try {
    for (const [root, files] of touched) backups.push(startBackup(root, files, { source: 'kb-derot' }));
  } catch (e) {
    for (const b of backups) discardBackup(b);
    throw e;
  }
  const ids = [];
  try {
    const dirs = new Map();
    for (const a of plan) {
      dirs.set(a.dir, true);
      if (a.action === 'delete') deleteEntry(a.dir, a.id);
      else if (a.action === 'update') {
        const e = readEntries(a.dir).find((x) => x.id === a.id);
        if (e) writeEntry(a.dir, { ...e, ...a.patch });
      }
    }
    for (const d of dirs.keys()) rebuildIndex(d);
  } finally {
    for (const b of backups) ids.push(finishBackup(b).id);
  }
  return { applied: plan.length, commits: [], committed: false, backups: ids };
}

const USAGE = 'cx-kb derot [--dry-run] [--tier <tier>] [--cwd <dir>] [--session <id>]';
const VALUE_FLAGS = ['--tier', '--cwd', '--session'];

export function run(argv = []) {
  const flags = {};
  const refuse = (error) => {
    const res = { ok: false, error };
    process.stdout.write(JSON.stringify(res) + '\n');
    return res;
  };
  const known = ['--dry-run', ...VALUE_FLAGS].join(', ');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help') {
      const res = { ok: true, usage: USAGE };
      process.stdout.write(JSON.stringify(res) + '\n');
      return res;
    }
    if (a === '--dry-run') flags.dry = true;
    else if (VALUE_FLAGS.includes(a)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return refuse(`flag ${a} needs a value; known flags: ${known}`);
      flags[a.slice(2)] = argv[++i];
    } else return refuse(`unknown argument: ${a}; known flags: ${known}`);
  }
  const cwd = flags.cwd ?? process.cwd();
  let tiers = tiersFor({ cwd, sessionId: flags.session ?? process.env.CLAUDE_CODE_SESSION_ID });
  let res;
  if (flags.tier) {
    tiers = tiers.filter((t) => t.tier === flags.tier);
    if (!tiers.length) res = { ok: false, error: `tier not available here: ${flags.tier}` };
  }
  if (!res) {
    const plan = planDerot({ tiers, now: Date.now(), projectRoot: cwd });
    const brief = plan.map(({ ref, action, reason, patch }) => ({ ref, action, reason, ...(patch ? { patch } : {}) }));
    res = flags.dry
      ? { ok: true, dryRun: true, plan: brief }
      : { ok: true, dryRun: false, plan: brief, ...applyDerot(plan) };
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  return res;
}

export function unusedEntries({ tiers, days = 30, now = Date.now() }) {
  const out = [];
  for (const t of tiers) {
    for (const e of readEntries(t.dir)) {
      if (!(Date.parse(e.last_used || e.created || 0) < now - days * DAY)) continue;
      out.push({ ref: `${PREFIX[t.tier]}:${e.id}`, tier: t.tier, dir: t.dir, id: e.id, title: e.title, body: e.body, last_used: e.last_used });
    }
  }
  return out;
}

export async function queueStale({ tiers, workspace, days = 30, now, decideFn = decide, resolveFn = resolveDecision } = {}) {
  const queued = [];
  for (const u of unusedEntries({ tiers, days, now })) {
    let d;
    try {
      d = await decideFn({ point: 'memory.stale', input: { ref: u.ref, title: u.title, body: u.body, last_used: u.last_used }, workspace });
    } catch (e) {
      d = { error: e.message };
    }
    if (d.id) resolveFn(d.id, 'keep', workspace);
    queued.push({ ref: u.ref, decision: d.id ?? null });
  }
  return queued;
}
