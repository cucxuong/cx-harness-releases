import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pidDirs as defaultPidDirs, readPidFiles } from './clipid.mjs';
import { cxHome, samePath } from './paths.mjs';
import { listProjects } from './project.mjs';
import { isPaused, readApprovals, topicDirs } from './topic.mjs';
import { pendingDecisions, readEvents } from '../hooks/driver.mjs';
import { specInfo } from '../bin/cx-state.mjs';
import { progressModel } from './progress.mjs';
import { awaitsMerge, mergeWait } from './specStatus.mjs';
import { resolveRepo } from './launch.mjs';

export const RECENT_MS = 20 * 60 * 1000;
export const OWNER_MAX_IDLE_MS = 12 * 60 * 60 * 1000;
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const kind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';
const CLOSED = new Set(['done', 'deferred', 'abandoned', 'skipped']);
const SPEC_OK = new Set(['approved', 'planned', 'in-progress', 'implementing', 'running']);
const SPEC_END = new Set(['done', 'abandoned', 'implemented', 'closed']);

export function ownerIsLive(s, now, lastActivityMs = 0) {
  if (s.live === false) return false;
  return (s.live === true && now - Math.max(s.mtime, lastActivityMs) <= OWNER_MAX_IDLE_MS) || now - s.mtime <= RECENT_MS;
}

function defaultAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function pidLiveness(dirs, alive) {
  const live = new Map();
  const starts = new Map();
  const bg = new Map();
  for (const p of readPidFiles(dirs)) {
    live.set(p.sessionId, (live.get(p.sessionId) ?? false) || !!alive(p.pid));
    starts.set(p.pid, p.start);
    if (p.kind === 'bg') bg.set(p.sessionId, (bg.get(p.sessionId) ?? false) || !!alive(p.pid));
  }
  return { live, starts, bg };
}

function recordedLive(s, starts, alive) {
  const pid = Number(s.cli_pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!alive(pid)) return false;
  const start = starts.get(pid);
  return !(s.cli_start != null && start != null && String(s.cli_start) !== start);
}

export function readSessions({ pidDirs, alive = defaultAlive } = {}) {
  const dir = join(cxHome(), 'state', 'sessions');
  const { live, starts, bg } = pidLiveness(pidDirs ?? defaultPidDirs(), alive);
  const out = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const s = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const id = f.slice(0, -5);
        out.push({ id, spec: s.spec ?? null, workspace: s.workspace ?? null, mtime: statSync(join(dir, f)).mtimeMs, live: live.get(id) ?? recordedLive(s, starts, alive), bg: bg.get(id) === true });
      } catch { }
    }
  }
  const known = new Set(out.map((s) => s.id));
  for (const [id, up] of bg) if (up && !known.has(id)) out.push({ id, spec: null, workspace: null, mtime: 0, live: true, bg: true });
  return out;
}

export const WRITER_WINDOW_MS = 30 * 60 * 1000;
export function liveWriter(events, sessions, now) {
  const live = new Set(sessions.filter((s) => s.live === true).map((s) => s.id));
  return events.findLast((e) => e.session && live.has(e.session) && now - Date.parse(e.ts) <= WRITER_WINDOW_MS)?.session ?? null;
}

const specDirs = (wsPath) => topicDirs(wsPath);

const ownsSpec = (s, dir) => !!s.spec && (samePath(s.spec, dir) || basename(s.spec) === basename(dir));

const normFile = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');

function openFiles(rows) {
  const open = rows.filter((r) => !CLOSED.has(kind(r.status)));
  const out = new Set();
  for (const r of open) {
    const line = /^\s*-\s*files:[ \t]*(.*)$/m.exec(r.plan ?? '')?.[1];
    if (!line || !line.trim()) return null;
    const ticked = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const p of ticked.length ? ticked : line.split(',')) if (p.trim()) out.add(normFile(p));
  }
  return out;
}

export function classify(dir, workspace, sessions, now) {
  const info = specInfo(dir);
  const spec = info.fm;
  const rows = info.rows;
  const events = readEvents(join(dir, 'ledger.jsonl'));
  const lastTs = info.last_event ? Date.parse(info.last_event) : NaN;
  const ageMin = Number.isFinite(lastTs) ? Math.max(0, Math.round((now - lastTs) / 60000)) : null;
  const owners = sessions.filter((s) => ownsSpec(s, dir)).sort((a, b) => b.mtime - a.mtime);
  const launchedId = events.findLast((e) => e.type === 'watch.launch')?.session;
  const launchedBg = launchedId ? sessions.find((s) => s.id === launchedId && s.bg && s.live === true) : undefined;
  const activity = Number.isFinite(lastTs) ? lastTs : 0;
  const liveOwner = owners.find((s) => ownerIsLive(s, now, activity)) ?? (launchedBg && ownerIsLive(launchedBg, now, activity) ? launchedBg : null);
  const recent = Number.isFinite(lastTs) && now - lastTs <= RECENT_MS && !(owners.length && owners.every((s) => s.live === false));
  const doneIds = new Set(rows.filter((r) => kind(r.status) === 'done').map((r) => r.id));
  const hasRunning = rows.some((r) => kind(r.status) === 'running');
  const pick = rows.find((r) => {
    const k = kind(r.status);
    return !CLOSED.has(k) && k !== 'blocked' && r.depends.every((d) => doneIds.has(d)) && (k !== 'running' || !(liveOwner || recent));
  });
  const running = rows.find((r) => kind(r.status) === 'running');
  const next = (running && (liveOwner || recent) ? running : pick)?.id ?? null;

  const specStatus = spec?.status ?? null;
  const planApproved = readApprovals(spec ?? {}).some((a) => a.what === 'plan');
  const awaiting = (specStatus != null && !SPEC_OK.has(specStatus) && !SPEC_END.has(specStatus)) || (!SPEC_END.has(specStatus) && !planApproved);
  const allClosed = rows.length > 0 && rows.every((r) => CLOSED.has(kind(r.status)));
  const pending = pendingDecisions(events).length > 0;

  const unmerged = allClosed && !SPEC_END.has(specStatus) && awaitsMerge(spec ?? {}, rows.map((r) => r.status));

  let state;
  let reason = null;
  let wait = null;
  if (SPEC_END.has(specStatus) || (allClosed && !unmerged)) state = 'done';
  else if (isPaused(spec)) { state = 'waiting-user'; reason = 'paused'; }
  else if (pending || awaiting) state = 'waiting-user';
  else if ((hasRunning || liveOwner) && (liveOwner || recent)) state = 'running';
  else if (unmerged) {
    state = 'waiting-user';
    reason = String(spec?.reopened ?? '').trim() ? 'gate' : 'merge';
    if (reason === 'merge') wait = mergeWait(events);
  }
  else if (pick && !liveOwner) state = 'ready';
  else state = 'blocked';

  const fm = spec ?? {};
  let repo = null;
  try { repo = normFile(resolveRepo(dir).repo); } catch { }
  const files = openFiles(rows);
  const pm = progressModel({ rows, events, now });
  const brief = (r) => (r ? { id: r.id, title: r.task ?? '' } : null);
  return {
    progress: pm.progress, duration: pm.duration.text, lastActivity: pm.lastActivity.ago,
    current: brief(running), nextTask: pm.next[0] ? { id: pm.next[0].id, title: pm.next[0].title } : null,
    id: info.id, dir: info.dir, workspace, state, ...(reason ? { reason } : {}), ...(wait ? { wait } : {}), next, priority: Number(fm.priority) || 0,
    depends: (fm.depends || '').split(/[\s,\[\]]+/).filter(Boolean),
    created: fm.created || basename(dir), owner: liveOwner?.id ?? null, age: ageMin,
    tier: pick?.tier || null, repo, openFiles: files,
  };
}

export function order(entries) {
  const cmp = (a, b) => b.priority - a.priority || String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id);
  const pool = [...entries].sort(cmp);
  const placed = new Set();
  const out = [];
  while (pool.length) {
    let i = pool.findIndex((e) => e.depends.every((d) => placed.has(d) || !pool.some((p) => p.id === d)));
    if (i < 0) i = 0;
    const [e] = pool.splice(i, 1);
    placed.add(e.id);
    out.push(e);
  }
  return out;
}

export function buildQueue({ now = Date.now(), platform = process.platform, pidDirs, alive, sessions = readSessions({ pidDirs, alive }) } = {}) {
  const fold = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const entries = [];
  for (const { name, path } of listProjects()) {
    for (const d of specDirs(path)) {
      try { entries.push(classify(d, name, sessions, now)); } catch { }
    }
  }
  const done = new Set(entries.filter((e) => e.state === 'done').map((e) => e.id));
  for (const e of entries) if (e.state === 'ready' && e.depends.some((d) => entries.some((x) => x.id === d) && !done.has(d))) e.state = 'blocked';
  for (const e of entries) {
    if (e.state !== 'ready') continue;
    if (!e.openFiles) { e.overlap = 'unchecked'; continue; }
    if (!e.repo) continue;
    const mine = new Set([...e.openFiles].map(fold));
    const hit = entries.find((r) => r.state === 'running' && r.id !== e.id && r.repo && fold(r.repo) === fold(e.repo) && r.openFiles
      && [...r.openFiles].some((f) => mine.has(fold(f))));
    if (hit) { e.state = 'blocked'; e.reason = `overlap:${hit.id}`; }
  }
  return order(entries);
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '~' : s);
const LIMIT = 3000;
const STATE_RANK = { running: 0, ready: 1, 'waiting-user': 2, blocked: 3, done: 4 };

export function statusTable(queue) {
  const counts = {};
  for (const e of queue) counts[e.state] = (counts[e.state] ?? 0) + 1;
  const sorted = [...queue].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]);
  const mk = (list, nameLen) => ({
    ok: true, counts,
    cols: ['spec', 'workspace', 'state', 'next', 'owner', 'age_min', 'reason'],
    rows: list.map((e) => [clip(e.id, nameLen), clip(e.workspace, 12), e.state, e.next, e.owner ? e.owner.slice(0, 8) : null, e.age, e.reason ? clip(e.reason, nameLen + 8) : null]),
    omitted: queue.length - list.length,
  });
  for (const nameLen of [48, 32, 24]) {
    for (let n = sorted.length; n >= 0; n--) {
      const t = mk(sorted.slice(0, n), nameLen);
      if (JSON.stringify(t).length < LIMIT) return t;
    }
  }
  return mk([], 24);
}
