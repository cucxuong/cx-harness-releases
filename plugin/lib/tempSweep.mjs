import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { removeTree } from './worktreeRemove.mjs';

const WIN = process.platform === 'win32';
const DAY = 86400000;
const LOCK = 'cx-e2e-lock';
const RUN = 'cx-e2e-run-';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fold = (s) => {
  const t = String(s ?? '').toLowerCase();
  return WIN ? t.replace(/\//g, '\\') : t;
};

export function namesFolder(text, folder) {
  const hay = fold(text);
  const want = fold(folder).replace(/[\\/]+$/, '');
  if (!want) return false;
  let at = hay.indexOf(want);
  while (at !== -1) {
    const next = hay.charAt(at + want.length);
    if (next === '' || next === '\\' || next === '/' || next === '"' || next === "'" || next === ' ') return true;
    at = hay.indexOf(want, at + 1);
  }
  return false;
}

const names = (p, folder) => namesFolder(p.cmd, folder) || namesFolder(p.exe, folder);

export function processSnapshot() {
  try {
    if (WIN) {
      const script = [
        '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;',
        '@(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId;',
        ' cmd = [string]$_.CommandLine; exe = [string]$_.ExecutablePath } }) | ConvertTo-Json -Compress',
      ].join('');
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
      if (r.status !== 0 || !r.stdout.trim()) return null;
      return [].concat(JSON.parse(r.stdout)).map((p) => ({ pid: p.pid, ppid: p.ppid, cmd: p.cmd ?? '', exe: p.exe ?? '' }));
    }
    const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
    if (r.status !== 0 || !r.stdout.trim()) return null;
    const out = [];
    for (const l of r.stdout.split(/\r?\n/)) {
      const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
      if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3], exe: m[3].split(' ')[0] });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

function defaultKill(pid) {
  if (WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
  else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

function defaultAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

export async function stopFolderProcesses(folder, opts = {}) {
  const procs = opts.processes ?? processSnapshot();
  if (!procs) return { stopped: [], alive: [] };
  const kill = opts.kill ?? defaultKill;
  const alive = opts.alive ?? defaultAlive;
  const waitMs = opts.waitMs ?? 15000;
  const self = new Set([process.pid]);
  for (let more = true; more;) {
    more = false;
    for (const p of procs) {
      if (self.has(p.pid) && p.ppid && !self.has(p.ppid)) {
        self.add(p.ppid);
        more = true;
      }
    }
  }
  const set = new Set(procs.filter((p) => !self.has(p.pid) && names(p, folder)).map((p) => p.pid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of procs) {
      if (!self.has(p.pid) && !set.has(p.pid) && set.has(p.ppid)) {
        set.add(p.pid);
        grew = true;
      }
    }
  }
  const stopped = [...set].sort((a, b) => a - b);
  for (const pid of stopped) kill(pid);
  const deadline = Date.now() + waitMs;
  let left = stopped.filter(alive);
  while (left.length && Date.now() < deadline) {
    await sleep(100);
    left = left.filter(alive);
  }
  return { stopped, alive: left };
}

export async function reapDeadRuns({ dir = tmpdir(), alive = defaultAlive, processes } = {}) {
  const res = { runs: [], stopped: [], alive: [], removed: [] };
  let list = [];
  try {
    list = readdirSync(dir).filter((n) => n.startsWith(RUN)).sort();
  } catch {
    return res;
  }
  let snapshot = processes;
  for (const name of list) {
    const folder = join(dir, name);
    let pid;
    try {
      pid = Number(JSON.parse(readFileSync(join(folder, 'owner.json'), 'utf8')).pid);
    } catch {
      continue;
    }
    if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
    snapshot ??= processSnapshot();
    if (!snapshot) return { ...res, snapshot: false };
    res.runs.push(folder);
    const r = await stopFolderProcesses(folder, { processes: snapshot });
    res.stopped.push(...r.stopped);
    res.alive.push(...r.alive);
    if (r.alive.length) continue;
    if (removeTree(folder).removed) res.removed.push(folder);
  }
  return res;
}

export function sweepTemp({ dir = tmpdir(), prefixes, olderThanMs = DAY, max = 100, now = Date.now, processes } = {}) {
  const res = { removed: [], skipped: [], failed: [] };
  let list = [];
  try {
    list = readdirSync(dir).sort();
  } catch {
    return res;
  }
  const t = now();
  let snapshot = processes;
  for (const name of list) {
    if (res.removed.length >= max) break;
    if (name === LOCK || name.startsWith(RUN) || !prefixes.some((p) => name.startsWith(p))) continue;
    const folder = join(dir, name);
    let st;
    try {
      st = lstatSync(folder);
    } catch {
      continue;
    }
    if (!st.isDirectory() || t - st.mtimeMs <= olderThanMs) continue;
    snapshot ??= processSnapshot();
    if (!snapshot) return { removed: [], skipped: [], failed: [], snapshot: false };
    if (snapshot.some((p) => names(p, folder))) {
      res.skipped.push(folder);
      continue;
    }
    const r = removeTree(folder);
    if (r.removed) res.removed.push(folder);
    else res.failed.push({ path: folder, code: r.held[0]?.code ?? 'ERR' });
  }
  return res;
}
