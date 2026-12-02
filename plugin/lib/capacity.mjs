import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { append } from './ledger.mjs';
import { configDirOf, cxHome, normPath, samePath } from './paths.mjs';
import { listProjects } from './project.mjs';
import { DEFAULTS, loadEnv } from './env.mjs';
import { computeSignals, loadEvents, median } from './signals.mjs';
import { specInfo } from '../bin/cx-state.mjs';
import { readTickets, topicDirs } from './topic.mjs';

export const DEFAULT_TOKENS = 60000;
export const RESERVE_MIN = 0;
export const RESERVE_MAX = 0.5;
export const LIMITS_MAX_AGE_MS = 30 * 60000;
const H5 = 5 * 3600e3;
const D7 = 7 * 24 * 3600e3;
const CLOSED = new Set(['done', 'deferred', 'abandoned', 'skipped']);
const kind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';

const tiers = JSON.parse(readFileSync(new URL('../catalog/tiers.json', import.meta.url), 'utf8'));
export const tierKey = (t) => {
  const d = tiers[String(t || '').trim().toLowerCase()] ?? tiers.std;
  return `${d.model}/${d.effort}`;
};

const readJsonl = (f) => {
  const out = [];
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { }
  }
  return out;
};

const wsList = (workspaces) =>
  workspaces ?? listProjects();

const reserveOf = (v) => {
  const r = Number(v?.CX_RESERVE ?? 0);
  return Math.min(RESERVE_MAX, Math.max(RESERVE_MIN, Number.isFinite(r) ? r : 0));
};

function usageOf(events) {
  const seen = new Set();
  const out = [];
  for (const e of events) {
    if (e.type !== 'task.end') continue;
    let tokens = 0;
    if (e.batch != null && e.batch_tokens != null) {
      if (!seen.has(e.batch)) { seen.add(e.batch); tokens = Number(e.batch_tokens); }
    } else if (e.tokens != null) tokens = Number(e.tokens);
    if (Number.isFinite(tokens) && tokens > 0) out.push({ ts: Date.parse(e.ts), tokens });
  }
  return out;
}

function tokensByKindTier(events) {
  const out = {};
  const batchSize = {};
  for (const e of events) if (e.type === 'task.end' && e.batch != null) batchSize[e.batch] = (batchSize[e.batch] ?? 0) + 1;
  for (const e of events) {
    if (e.type !== 'task.end' || !e.tier) continue;
    let t = Number(e.tokens);
    if (e.batch != null && e.batch_tokens != null) t = Number(e.batch_tokens) / (batchSize[e.batch] || 1);
    else if (!(t > 0) && e.usage) t = Object.values(e.usage).reduce((s, x) => s + (Number(x) || 0), 0);
    if (Number.isFinite(t) && t > 0) (out[`${e.kind ?? 'agent'}|${e.tier}`] ??= []).push(t);
  }
  return Object.fromEntries(Object.entries(out).map(([k, xs]) => [k, median(xs)]));
}

export function loadStats({ workspaces } = {}) {
  const list = wsList(workspaces);
  const events = list.flatMap((w) => loadEvents(w.path));
  const byTier = computeSignals(events).tokens_per_task_by_tier;
  const med = Object.fromEntries(Object.entries(byTier).map(([k, v]) => [k, v.median_tokens_per_task]));
  const ratios = {};
  for (const w of list) {
    for (const r of readJsonl(join(w.path, 'ledger', 'capacity.jsonl'))) {
      if (r.type === 'capacity.spec' && r.base > 0 && r.actual > 0) (ratios[r.level ?? 'default'] ??= []).push(r.actual / r.base);
    }
  }
  const factors = Object.fromEntries(Object.entries(ratios).map(([l, xs]) => [l, Math.min(4, Math.max(0.25, median(xs)))]));
  return { median: med, overall: median(Object.values(med)), factors, usage: usageOf(events), byKindTier: tokensByKindTier(events) };
}

const perTask = (stats, tier) => stats?.median?.[tierKey(tier)] ?? stats?.median?.['sonnet/medium'] ?? stats?.overall ?? DEFAULT_TOKENS;
export const expectedTokens = (stats, tier, kind = 'agent') =>
  Math.round(stats?.byKindTier?.[`${kind}|${String(tier || '').trim().toLowerCase()}`] ?? perTask(stats, tier));
const specBase = (rows, stats) => rows.reduce((s, r) => s + perTask(stats, r.tier), 0);

export function estimateSpec(specDir, stats) {
  const info = specInfo(specDir);
  const open = info.rows.filter((r) => !CLOSED.has(kind(r.status)));
  return Math.round(specBase(open, stats) * (stats?.factors?.[info.level ?? 'default'] ?? 1));
}

const inFolder = (list, configDir) =>
  configDir == null ? list : list.filter((s) => samePath(s.configDir || configDirOf({}), configDir));

export function readSessionLimits({ configDir } = {}) {
  const list = [];
  const dir = join(cxHome(), 'state', 'sessions');
  if (!existsSync(dir)) return list;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const p = join(dir, f);
      const s = JSON.parse(readFileSync(p, 'utf8'));
      const at = typeof s.limits_at === 'number' && Number.isFinite(s.limits_at) ? s.limits_at : null;
      list.push({ limits: s.limits, mtime: statSync(p).mtimeMs, at, configDir: s.configDir });
    } catch { }
  }
  return inFolder(list, configDir);
}

const entryTime = (s) => s.at ?? s.mtime ?? 0;
const hasLimits = (s) => s?.limits && (s.limits.five_hour || s.limits.seven_day);

function freshestSession(sessions, configDir) {
  const list = inFolder(sessions ?? readSessionLimits(), configDir);
  return list.filter(hasLimits).sort((a, b) => entryTime(b) - entryTime(a))[0] ?? null;
}
function currentLimits(sessions, configDir, now) {
  const list = inFolder(sessions ?? readSessionLimits(), configDir);
  const cur = list.filter((s) => hasLimits(s) && Number.isFinite(s.at) && Math.abs(now - s.at) <= LIMITS_MAX_AGE_MS);
  return cur.sort((a, b) => b.at - a.at)[0]?.limits ?? null;
}

export function sessionReading({ sessions, configDir } = {}) {
  const s = freshestSession(sessions, configDir);
  if (!s) return null;
  const win = (l) => (l && Number.isFinite(Number(l.used_percentage))
    ? { usedPct: Number(l.used_percentage), resetsAt: Number(l.resets_at) > 0 ? Number(l.resets_at) * 1000 : null } : null);
  return { fiveHour: win(s.limits.five_hour), sevenDay: win(s.limits.seven_day), at: entryTime(s), source: 'statusline' };
}

export function limitReading({ snap, sessions, configDir } = {}) {
  const own = snap && (snap.fiveHour || snap.sevenDay) ? snap : null;
  const sess = sessionReading({ sessions, configDir });
  return own && !(Number(sess?.at) > (Number(own.at) || 0)) ? own : (sess ?? own);
}

export function exhaustedWindow(reading, now = Date.now()) {
  let out = null;
  for (const [window, k] of [['five_hour', 'fiveHour'], ['seven_day', 'sevenDay']]) {
    const w = reading?.[k];
    if (!w || !(Number(w.usedPct) >= 100) || !(Number(w.resetsAt) > now)) continue;
    if (!out || Number(w.resetsAt) > out.until) out = { window, until: Number(w.resetsAt) };
  }
  return out;
}

export function belowLimit(reading, now = Date.now()) {
  const wins = [reading?.fiveHour, reading?.sevenDay].filter(Boolean);
  return wins.length > 0 && wins.every((w) => Number(w.usedPct) < 100 || (Number(w.resetsAt) > 0 && Number(w.resetsAt) <= now));
}

export function windowRemaining({ env, sessions, usage = [], now = Date.now(), configDir } = {}) {
  const v = env?.values ?? env ?? {};
  const budget = { five_hour: Number(v.CX_BUDGET_5H), seven_day: Number(v.CX_BUDGET_7D) };
  const span = { five_hour: H5, seven_day: D7 };
  const lim = currentLimits(sessions, configDir, now);
  const out = {};
  for (const w of ['five_hour', 'seven_day']) {
    const b = budget[w] > 0 ? budget[w] : null;
    const used = usage.filter((u) => u.ts >= now - span[w]).reduce((s, u) => s + u.tokens, 0);
    const l = lim?.[w];
    if (l && Number.isFinite(Number(l.used_percentage))) {
      const stale = Number(l.resets_at) > 0 && Number(l.resets_at) * 1000 < now;
      const pct = stale ? 0 : Math.min(100, Math.max(0, Number(l.used_percentage)));
      const r = { source: 'limits', used_pct: pct, remaining_pct: 100 - pct };
      if (b) r.tokens = Math.round(b * (1 - pct / 100));
      else if (pct >= 5 && used > 0) r.tokens = Math.round((used / (pct / 100)) * (1 - pct / 100));
      out[w] = r;
    } else if (b) {
      out[w] = { source: 'budget', tokens: Math.max(0, b - used), remaining_pct: Math.max(0, Math.round((1 - used / b) * 100)) };
    }
  }
  return Object.keys(out).length ? out : { unknown: true };
}

export function allowedConcurrency({ queue = [], env, stats, sessions, now, configDir, limits } = {}) {
  const v = env?.values ?? env ?? {};
  const max = Math.max(0, parseInt(v.CX_MAX_WORKERS ?? DEFAULTS.CX_MAX_WORKERS, 10) || 0);
  if (exhaustedWindow(limitReading({ snap: limits, sessions, configDir }), now ?? Date.now())) return 0;
  const win = windowRemaining({ env: v, sessions, usage: stats?.usage, now, configDir });
  if (win.unknown) return max;
  const reserve = reserveOf(v);
  const ws = Object.values(win);
  if (ws.some((w) => w.remaining_pct / 100 <= reserve)) return 0;
  if (!(reserve > 0)) return max;
  const sized = ws.filter((w) => w.tokens != null);
  if (!sized.length) return max;
  const avail = Math.min(...sized.map((w) => w.tokens * (1 - reserve)));
  let sum = 0;
  let n = 0;
  for (const e of queue.filter((q) => q.state === 'ready')) {
    sum += estimateSpec(e.dir, stats);
    if (sum > avail || n >= max) break;
    n++;
  }
  return n;
}

export function band({ remaining, reserve = 0, env } = {}) {
  if (remaining == null || !Number.isFinite(Number(remaining))) return 'green';
  const v = env?.values ?? env ?? {};
  const num = (x, d) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : d);
  const green = num(v.CX_BAND_GREEN, 0.5);
  const red = num(v.CX_BAND_RED, 0.2);
  const eff = Number(remaining) - (Number.isFinite(Number(reserve)) ? Number(reserve) : 0);
  if (eff >= green) return 'green';
  if (eff < red) return 'red';
  return 'yellow';
}

export function currentBand({ env, sessions, usage = [], now, configDir } = {}) {
  const v = env?.values ?? env ?? {};
  const win = windowRemaining({ env: v, sessions, usage, now, configDir });
  const reserve = reserveOf(v);
  const pcts = win.unknown ? [] : Object.values(win).map((w) => w.remaining_pct / 100);
  if (!pcts.length) return 'unknown';
  return band({ remaining: pcts.length ? Math.min(...pcts) : null, reserve, env: v });
}

const specDirs = (wsPath) => topicDirs(wsPath).filter((d) => readTickets(d).length > 0);

export function calibrate({ workspaces } = {}) {
  const list = wsList(workspaces);
  const stats = loadStats({ workspaces: list });
  const envValues = loadEnv({ workspace: list[0]?.path }).values;
  const w5 = windowRemaining({ env: envValues, usage: stats.usage }).five_hour;
  const budget5h = Number(envValues.CX_BUDGET_5H);
  const windowTokens = budget5h > 0 ? budget5h : w5?.source === 'limits' && w5.tokens > 0 && w5.remaining_pct > 0 ? Math.round(w5.tokens / (w5.remaining_pct / 100)) : null;
  const logged = [];
  for (const w of list) {
    const file = join(w.path, 'ledger', 'capacity.jsonl');
    const have = new Set(readJsonl(file).filter((r) => r.type === 'capacity.spec').map((r) => r.spec));
    for (const dir of specDirs(w.path)) {
      const info = specInfo(dir);
      if (have.has(info.id) || !info.rows.length || !info.rows.every((r) => CLOSED.has(kind(r.status)))) continue;
      const ev = readJsonl(join(dir, 'ledger.jsonl'));
      const actual = usageOf(ev).reduce((s, u) => s + u.tokens, 0);
      const ended = new Set(ev.filter((e) => e.type === 'task.end' && e.status === 'done').map((e) => e.task));
      const ran = info.rows.filter((r) => ended.has(r.id));
      if (!actual || !ran.length) continue;
      const base = Math.round(specBase(ran, stats));
      const level = info.level ?? 'default';
      logged.push(append(file, {
        type: 'capacity.spec', spec: info.id, workspace: w.name, level, tasks: ran.length, base,
        estimate: Math.round(base * (stats.factors[level] ?? 1)), actual, ...(windowTokens ? { window_tokens: windowTokens } : {}),
      }));
    }
  }
  const fit = loadStats({ workspaces: list });
  return { ok: true, logged: logged.length, specs: logged.map((r) => r.spec), factors: fit.factors, median: fit.median };
}

export function run(argv = []) {
  if (argv[0] === 'budget' && argv[1]) return { ok: true, tier: argv[1], kind: argv[2] ?? 'agent', tokens: expectedTokens(loadStats({}), argv[1], argv[2] ?? 'agent') };
  if (argv[0] !== 'calibrate') throw new Error('usage: capacity calibrate | budget <tier> [kind]');
  return calibrate({});
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { process.stdout.write(JSON.stringify(run(process.argv.slice(2))) + '\n'); } catch (e) { process.stderr.write(`capacity: ${e.message}\n`); process.exit(1); }
}
