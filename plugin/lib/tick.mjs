import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cxHome, normPath } from './paths.mjs';
import { loadEnv } from './env.mjs';
import { append, setTaskStatus } from './ledger.mjs';
import { allowedConcurrency, belowLimit, currentBand, exhaustedWindow, limitReading, loadStats, readSessionLimits } from './capacity.mjs';
import { launchMode, runLogEnd } from './launch.mjs';
import { limitWindow } from './usageLimit.mjs';
import { prCheckState } from './pr.mjs';
import { notify as realNotify } from './notify.mjs';
import { checkVersion } from './platform.mjs';
import { buildQueue, liveWriter, readSessions } from './queue.mjs';
import { profileEnv, profileOfWorkspace, readProfiles } from './profiles.mjs';
import { listProjects, projectPath } from './project.mjs';
import { readEvents } from '../hooks/driver.mjs';
import { specInfo } from '../bin/cx-state.mjs';
import { publishTopic } from './board.mjs';

const DAY_MS = 24 * 3600 * 1000;
const kind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0];
const minutes = (v, d) => (Number(v) > 0 ? Number(v) : d);
const stateFile = () => join(cxHome(), 'state', 'watch.json');
const BAND_RANK = { green: 0, unknown: 1, yellow: 2, red: 3 };
const RESUME_AFTER_MS = 2 * 60000;
const BACKOFF_MIN = [60, 120, 240, 360];
const LIMIT_UNKNOWN_MS = 7 * DAY_MS;
const OWNER_DEAD_MIN_IDLE_MS = 2 * 60000;
const isProgress = (e) => !/^(watch\.|notify)/.test(e.type ?? '');
const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const pidAlive = (pid) => {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};
const redSet = (ws) => new Set(ws.red_notified === true ? ['default'] : Array.isArray(ws.red_notified) ? ws.red_notified : []);

function readWatchState() {
  try { return JSON.parse(readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}
function writeWatchState(s) {
  const f = stateFile();
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  renameSync(tmp, f);
}

export function stallPhase(events, now, { stallMin, relaunchMin }) {
  const isWatch = (e) => /^(watch\.|notify)/.test(e.type ?? '');
  let progress = NaN;
  for (const e of events) if (!isWatch(e) && Date.parse(e.ts) > (progress || 0)) progress = Date.parse(e.ts);
  const deferred = events.findLast((e) => e.type === 'watch.deferred');
  const ended = deferred && Math.min(...events.filter((e) => (e.type === 'watch.relaunch' || e.type === 'watch.nudge') && Date.parse(e.ts) >= Date.parse(deferred.ts)).map((e) => Date.parse(e.ts)));
  const until = Math.min(Date.parse(deferred?.until), ended || Infinity);
  if (until > (progress || 0)) progress = until;
  if (!Number.isFinite(progress)) return { phase: 'none' };
  const after = (t) => events.filter((e) => e.type === t && Date.parse(e.ts) >= progress).map((e) => Date.parse(e.ts)).sort((a, b) => b - a)[0];
  const nudge = after('watch.nudge');
  const relaunch = after('watch.relaunch');
  const idle = (now - progress) / 60000;
  if (relaunch != null) return (now - relaunch) / 60000 >= stallMin ? { phase: 'block', idle } : { phase: 'wait', idle };
  if (nudge != null) return (now - nudge) / 60000 >= relaunchMin ? { phase: 'relaunch', idle } : { phase: 'wait', idle };
  return idle >= stallMin ? { phase: 'nudge', idle } : { phase: 'none', idle };
}

const noLauncher = ({ dryRun } = {}) => (dryRun ? { ok: true } : { ok: false, error: 'no launcher given: the CX app starts working sessions' });

export function tick({ dryRun = false, now = Date.now(), env = process.env, launch = noLauncher, notify = realNotify, exec, prCheck = prCheckState, limits } = {}) {
  const relaunchMin = minutes(env.CX_RELAUNCH_MIN, 10);
  const sessions = readSessions();
  const queue = buildQueue({ now, sessions });
  const parallel = queue.filter((q) => q.state === 'running').length >= 2;
  const stallMin = parallel ? minutes(env.CX_STALL_MIN_PARALLEL, 10) : minutes(env.CX_STALL_MIN, 20);
  const res = { ok: true, launched: [], nudged: [], relaunched: [], blocked: [], deferred: [], platform_changed: false, next_wakeup_s: 3600, stall_min: stallMin };
  const at = new Date(now).toISOString();
  const put = (file, e) => append(file, { ts: at, ...e });
  res.at = at;
  if (dryRun) { res.dry_run = true; res.withheld = []; }
  const errors = [];
  const profiles = readProfiles(env);
  const multi = profiles.length > 1;
  const wsProfile = new Map();
  const profileOf = (q) => {
    if (!wsProfile.has(q.workspace)) wsProfile.set(q.workspace, profileOfWorkspace(projectPath(q.workspace), profiles));
    return wsProfile.get(q.workspace);
  };
  const launchIn = (q, a) => {
    const profile = profileOf(q);
    return launch({ ...a, env: profileEnv(env, profile), profile: { id: profile.id, configDir: profile.configDir } });
  };
  const stalled = new Set();
  const blocked = new Set();
  const withhold = (q, task, reason) => {
    stalled.add(q.id);
    if (dryRun) res.withheld.push({ spec: q.id, task: task.id, reason });
  };
  const limitSessions = readSessionLimits();

  const work = [];
  const lastEnd = new Map();
  for (const q of queue) {
    if (q.state === 'done' || q.state === 'waiting-user') continue;
    const info = specInfo(q.dir);
    const task = info.rows.find((r) => kind(r.status) === 'running');
    if (!task) continue;
    const ledger = join(q.dir, 'ledger.jsonl');
    const events = readEvents(ledger);
    const li = events.findLastIndex((x) => x.type === 'watch.launch');
    const l = events[li];
    if (l?.log && !pidAlive(l.pid) && !events.slice(li + 1).some((x) => x.type === 'watch.session.end')) {
      const end = runLogEnd(l.log);
      if (end) {
        const e = { ts: new Date(Math.min(Number(end.at) || now, now)).toISOString(), type: 'watch.session.end', session: l.session ?? null, cause: end.cause, message: end.message, turns: null };
        if (!dryRun) append(ledger, e);
        events.push(e);
      }
    }
    const end = events.findLast((x) => x.type === 'watch.session.end' && x.cause === 'limit');
    const pid = profileOf(q).id;
    if (end && !(Date.parse(lastEnd.get(pid)?.ts) >= Date.parse(end.ts))) lastEnd.set(pid, end);
    work.push({ q, task, ledger, events });
  }
  const readings = new Map();
  const readingOf = (p) => {
    if (!readings.has(p.id)) readings.set(p.id, limitReading({ snap: limits?.[p.id], sessions: limitSessions, configDir: multi ? p.configDir : undefined }));
    return readings.get(p.id);
  };
  const exhausted = (p, events, period) => {
    const reading = readingOf(p);
    const win = exhaustedWindow(reading, now);
    if (win) return win;
    const end = lastEnd.get(p.id);
    if (!end) return null;
    const t = Date.parse(end.ts);
    if (Number(reading?.at) > t && belowLimit(reading, now)) return null;
    if (events.some((x) => Date.parse(x.ts) > t && (isProgress(x) || x.type === 'watch.launch' || x.type === 'watch.relaunch'))) return null;
    if (period?.window != null && t < Date.parse(period.until)) return null;
    const window = limitWindow(end.message);
    const reset = Number(reading?.[window === 'five_hour' ? 'fiveHour' : 'sevenDay']?.resetsAt);
    if (window && reset > t) return reset > now ? { window, until: reset } : null;
    return { window: null, until: null };
  };

  for (const { q, task, ledger, events } of work) {
    const owners = sessions.filter((s) => s.spec && (s.spec === q.dir || basename(s.spec) === q.id))
      .sort((a, b) => b.mtime - a.mtime);
    const owner = owners[0]?.id ?? q.owner ?? null;
    const progressTs = Math.max(0, ...events.filter((x) => !/^(watch\.|notify)/.test(x.type ?? '')).map((x) => Date.parse(x.ts)).filter(Number.isFinite));
    const chain = events.filter((x) => x.type === 'watch.deferred' && Date.parse(x.ts) >= progressTs);
    const period = chain.at(-1);
    const reading = period ? readingOf(profileOf(q)) : null;
    const released = period && Number(reading?.at) > Date.parse(period.ts) && belowLimit(reading, now);
    const waiting = period && !released && now < Date.parse(period.until) + RESUME_AFTER_MS;
    const out = waiting ? null : exhausted(profileOf(q), events, period);
    if (waiting) {
      stalled.add(q.id);
      res.deferred.push({ spec: q.id, task: task.id, window: period.window ?? null, until: period.until });
      continue;
    }
    if (out) {
      stalled.add(q.id);
      let run = chain.length;
      while (run > 0 && chain[run - 1].window == null) run--;
      if (out.until == null && run < chain.length && now - Date.parse(chain[run].ts) >= LIMIT_UNKNOWN_MS) {
        if (!dryRun) {
          try {
            setTaskStatus(q.dir, task.id, 'blocked: limit state unknown for 7 days');
            publishTopic(q.dir);
            put(ledger, { type: 'watch.blocked', task: task.id, reason: 'limit-unknown' });
            notify('watch.blocked', { title: `CX: ${q.id} blocked`, body: `${task.id}: the usage limit state is not known for 7 days`, workspace: dirname(dirname(q.dir)), spec: q.dir });
          } catch (e) { errors.push({ spec: q.id, error: e.message }); continue; }
        }
        res.blocked.push({ spec: q.id, task: task.id });
        stalled.delete(q.id);
        blocked.add(q.id);
        continue;
      }
      const until = new Date(out.until ?? now + BACKOFF_MIN[Math.min(chain.length, BACKOFF_MIN.length - 1)] * 60000).toISOString();
      if (!dryRun) {
        put(ledger, { type: 'watch.deferred', task: task.id, reason: 'limit', window: out.window, until });
        if (!chain.length) {
          const when = out.until == null ? 'the reset time is not known' : `the limit resets at ${hhmm(out.until)}`;
          notify('watch.deferred', { title: `CX: ${q.id} waits for the usage limit`, body: `${task.id} goes on after the reset; ${when}`, workspace: dirname(dirname(q.dir)), spec: q.dir });
        }
      }
      res.deferred.push({ spec: q.id, task: task.id, window: out.window, until });
      continue;
    }
    if (period && !events.some((x) => (x.type === 'watch.relaunch' || x.type === 'watch.nudge') && Date.parse(x.ts) >= Date.parse(period.ts))) {
      stalled.add(q.id);
      if (q.owner) {
        if (!dryRun) put(ledger, { type: 'watch.nudge', task: task.id, owner: q.owner, idle_min: 0 });
        res.nudged.push({ spec: q.id, task: task.id, owner: q.owner, idle_min: 0 });
        continue;
      }
      const writer = liveWriter(events, sessions, now);
      if (writer) { withhold(q, task, `live-writer:${writer}`); continue; }
      const r = dryRun ? { ok: true } : launchIn(q, { specDir: q.dir, now });
      if (!r.ok) { errors.push({ spec: q.id, error: r.error }); continue; }
      if (!dryRun) put(ledger, { type: 'watch.relaunch', task: task.id, pid: r.pid ?? null, idle_min: 0, reason: 'limit-reset' });
      res.relaunched.push({ spec: q.id, task: task.id, pid: r.pid ?? null, idle_min: 0, reason: 'limit-reset' });
      continue;
    }
    let st = stallPhase(events, now, { stallMin, relaunchMin });
    const idle = Math.round(st.idle ?? 0);
    let reason;
    const relaunchedSince = events.some((x) => x.type === 'watch.relaunch' && Date.parse(x.ts) >= progressTs);
    if (owners.length && owners.every((s) => s.live === false) && !relaunchedSince && st.phase !== 'block') {
      const writer = liveWriter(events, sessions, now);
      const why = writer ? `live-writer:${writer}` : now - progressTs < OWNER_DEAD_MIN_IDLE_MS ? 'too-soon' : null;
      if (why) { withhold(q, task, why); continue; }
      st = { ...st, phase: 'relaunch' };
      reason = 'owner-dead';
    }
    if (st.phase === 'none' && q.state !== 'running') stalled.add(q.id);
    if (st.phase === 'none') continue;
    stalled.add(q.id);
    if (st.phase === 'nudge') {
      if (!dryRun) put(ledger, { type: 'watch.nudge', task: task.id, owner, idle_min: idle });
      res.nudged.push({ spec: q.id, task: task.id, owner, idle_min: idle });
    } else if (st.phase === 'relaunch') {
      const r = dryRun ? { ok: true } : launchIn(q, { specDir: q.dir, now });
      if (!r.ok) { errors.push({ spec: q.id, error: r.error }); continue; }
      if (!dryRun) put(ledger, { type: 'watch.relaunch', task: task.id, pid: r.pid ?? null, idle_min: idle, ...(reason ? { reason } : {}) });
      res.relaunched.push({ spec: q.id, task: task.id, pid: r.pid ?? null, idle_min: idle, ...(reason ? { reason } : {}) });
    } else if (st.phase === 'block') {
      if (!dryRun) {
        try {
          setTaskStatus(q.dir, task.id, 'blocked');
          publishTopic(q.dir);
          put(ledger, { type: 'watch.blocked', task: task.id, idle_min: idle });
          notify('watch.blocked', { title: `CX: ${q.id} blocked`, body: `${task.id} stalled twice (${idle} min without progress)`, workspace: dirname(dirname(q.dir)), spec: q.dir });
        } catch (e) { errors.push({ spec: q.id, error: e.message }); continue; }
      }
      res.blocked.push({ spec: q.id, task: task.id });
      stalled.delete(q.id);
      blocked.add(q.id);
    }
  }

  const running = new Set([...queue.filter((q) => q.state === 'running').map((q) => q.id), ...stalled]);
  const byId = new Map(queue.map((q) => [q.id, q]));
  let conf = {};
  try { conf = loadEnv({}).values ?? {}; } catch { }
  let stats = null;
  try { stats = loadStats(); } catch (e) { errors.push({ error: `capacity: ${e.message}` }); }
  const slots = new Map();
  const report = [];
  const ids = new Set(profiles.map((p) => p.id));
  try {
    const ws = readWatchState();
    const keep = [...redSet(ws)].filter((id) => ids.has(id));
    const stored = ws.red_notified;
    if (!dryRun && stored !== undefined && JSON.stringify(stored) !== JSON.stringify(keep)) {
      const { red_notified, ...rest } = ws;
      writeWatchState(keep.length ? { ...rest, red_notified: keep } : rest);
    }
  } catch (e) { errors.push({ error: `red: ${e.message}` }); }
  for (const p of profiles) {
    const tag = multi ? { profile: p.id } : {};
    const pq = queue.filter((q) => profileOf(q).id === p.id);
    const prun = [...running].filter((id) => byId.has(id) && profileOf(byId.get(id)).id === p.id).length;
    const penv = { ...conf, ...env, ...(p.maxWorkers ? { CX_MAX_WORKERS: String(p.maxWorkers) } : {}) };
    const configDir = multi ? p.configDir : undefined;
    let pstats = stats;
    if (multi && stats) {
      try {
        const list = listProjects().filter((w) => profileOfWorkspace(w.path, profiles).id === p.id).map((w) => ({ name: w.name, path: normPath(w.path) }));
        pstats = { ...stats, usage: loadStats({ workspaces: list }).usage };
      } catch (e) { errors.push({ error: `capacity: ${e.message}`, ...tag }); }
    }
    let cap = 0;
    try {
      if (!pstats) throw new Error('no stats');
      cap = allowedConcurrency({ queue: pq, env: penv, stats: pstats, sessions: limitSessions, now, configDir, limits: limits?.[p.id] });
    } catch (e) { if (pstats) errors.push({ error: `capacity: ${e.message}`, ...tag }); }
    let b = 'green';
    let bandOk = true;
    try {
      b = currentBand({ env: penv, sessions: limitSessions, usage: pstats?.usage ?? [], now, configDir });
    } catch (e) { bandOk = false; errors.push({ error: `band:${e.message}`, ...tag }); }
    report.push({ id: p.id, band: b, cap, running: prun });
    try {
      const ws = readWatchState();
      const red = redSet(ws);
      if (b === 'red' && !red.has(p.id)) {
        if (!dryRun) {
          const title = multi ? `CX: quota red (${p.name})` : 'CX: quota red';
          notify('watch.red', { title, body: 'The quota is nearly used up; work goes on until the limit and then waits for the reset' });
          writeWatchState({ ...ws, red_notified: [...red, p.id] });
        }
      } else if (bandOk && b !== 'red' && red.has(p.id) && !dryRun) {
        red.delete(p.id);
        const { red_notified, ...rest } = ws;
        writeWatchState(red.size ? { ...rest, red_notified: [...red] } : rest);
      }
    } catch (e) { errors.push({ error: `red: ${e.message}`, ...tag }); }
    slots.set(p.id, cap - prun);
  }
  res.band = report.reduce((w, r) => (BAND_RANK[r.band] > BAND_RANK[w] ? r.band : w), 'green');
  if (multi) res.profiles = report;
  for (const q of queue.filter((e) => e.state === 'ready' && !stalled.has(e.id) && !blocked.has(e.id))) {
    const id = profileOf(q).id;
    if (!(slots.get(id) > 0)) continue;
    const r = launchIn(q, { specDir: q.dir, dryRun, now });
    if (r.ok) { res.launched.push({ spec: q.id, pid: r.pid ?? null }); running.add(q.id); slots.set(id, slots.get(id) - 1); }
    else errors.push({ spec: q.id, error: r.error });
  }

  for (const q of queue.filter((e) => e.state === 'waiting-user' && e.reason === 'merge' && (e.wait === 'check' || e.wait === 'merge') && !e.owner)) {
    const profile = profileOf(q);
    if (!(slots.get(profile.id) > 0)) continue;
    if (launchMode(projectPath(q.workspace), profileEnv(env, profile)).mode !== 'bypassPermissions') continue;
    const events = readEvents(join(q.dir, 'ledger.jsonl'));
    const last = events.findLastIndex((x) => x.type === 'git.merge.wait');
    if (last < 0 || events.slice(last + 1).some((x) => x.type === 'watch.launch')) continue;
    if (q.wait === 'check' && !['green', 'red', 'none'].includes(prCheck(events[last].pr, q.repo))) continue;
    const r = launchIn(q, { specDir: q.dir, dryRun, now });
    if (r.ok) { res.launched.push({ spec: q.id, pid: r.pid ?? null, reason: 'merge' }); running.add(q.id); slots.set(profile.id, slots.get(profile.id) - 1); }
    else errors.push({ spec: q.id, error: r.error });
  }

  try {
    const ws = readWatchState();
    if (!(now - (ws.platform_checked_at ?? 0) < DAY_MS)) {
      const v = checkVersion(exec ? { exec } : {});
      res.platform_changed = v.changed;
      if (v.changed) res.platform = { current: v.current, last: v.last };
      if (!dryRun) writeWatchState({ ...ws, platform_checked_at: now });
    }
  } catch (e) { errors.push({ error: `platform: ${e.message}` }); }

  res.running = running.size;
  res.next_wakeup_s = running.size > 0 ? 1800 : 3600;
  if (errors.length) res.errors = errors;
  return res;
}

export const NOT_HERE = 'the watchdog runs in the CX app, not in this session: ask it with `cx-super watchdog tick` (preview what a tick would do: `cx-watch tick --dry-run`)';

export function run(argv = [], opts = {}) {
  const out = argv.includes('--dry-run') ? tick({ ...opts, dryRun: true }) : { ok: false, error: NOT_HERE };
  process.stdout.write(JSON.stringify(out) + '\n');
  if (!out.ok && out.error === NOT_HERE) process.exitCode = 1;
  return out;
}
