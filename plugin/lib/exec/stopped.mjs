import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { readTicket } from '../topic.mjs';
import { append as appendLedger } from '../ledger.mjs';
import { expectedFiles, fail, gitIn, out, read, specDir, ticketOrFail, workDir } from './common.mjs';

function processTable() {
  const opts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, windowsHide: true };
  const r = process.platform === 'win32'
    ? spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }",
    ], opts)
    : spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'args='], opts);
  const table = new Map();
  for (const l of String(r.stdout ?? '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(l);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
  }
  return table;
}

const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function runMatcher(dir, id) {
  const re = new RegExp(`cx-exec(?:\\.mjs)?["']?\\s+run\\s+("[^"]*"|'[^']*'|\\S+)\\s+["']?${reEsc(id)}["']?(?:\\s|$)`);
  const spec = basename(dir).toLowerCase();
  return (cmd) => {
    const m = re.exec(cmd);
    return Boolean(m) && m[1].toLowerCase().includes(spec);
  };
}

function killRunTrees(pids, isOwn) {
  const table = processTable();
  if (!table.size) return { killed: [], left: pids.filter(isAlive), skipped: [] };
  const keep = new Set();
  for (let p = process.pid; p && !keep.has(p); p = table.get(p)?.ppid) keep.add(p);
  const kids = new Map();
  for (const [pid, { ppid }] of table) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  const targets = [];
  const skipped = [];
  for (const pid of pids) {
    const me = table.get(pid);
    if (me && !isOwn(me.cmd)) { skipped.push(pid); continue; }
    const tree = [pid];
    for (let i = 0; i < tree.length; i++) for (const c of kids.get(tree[i]) ?? []) if (!tree.includes(c)) tree.push(c);
    for (const p of tree) if (!keep.has(p) && !targets.includes(p) && (p !== pid || me)) targets.push(p);
  }
  if (targets.length) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', ...targets.flatMap((p) => ['/PID', String(p)])], { stdio: 'ignore', windowsHide: true });
    else for (const p of targets) { try { process.kill(p, 'SIGKILL'); } catch { } }
  }
  for (let i = 0; i < 50 && targets.some(isAlive); i++) pause(100);
  const left = targets.filter(isAlive);
  return { killed: targets.filter((p) => !left.includes(p)), left, skipped };
}

function taskFiles(dir, id, cwd, base) {
  const root = realpathSync(cwd);
  const under = (p, self) => {
    const r = relative(root, p);
    return r === '' ? self : !r.startsWith('..') && !isAbsolute(r);
  };
  const files = [];
  const rejected = [];
  for (const path of expectedFiles(readTicket(dir, id)?.plan ?? '').filter((f) => /^[^()\s]+$/.test(f) && /[./]/.test(f))) {
    let why = isAbsolute(path) || /^[a-z]:/i.test(path) || /^[\\/]/.test(path) ? 'absolute'
      : path.split(/[\\/]/).includes('..') ? 'dot-dot'
      : /[*?[\]]/.test(path) ? 'glob'
      : /[\\/]$/.test(path) ? 'directory'
      : null;
    const f = path.replace(/\\/g, '/');
    const abs = resolve(root, f);
    if (!why && !under(abs, false)) why = 'outside work dir';
    if (!why) {
      let p = dirname(abs);
      while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
      if (!under(realpathSync(p), true)) why = 'outside work dir';
      else if (existsSync(abs) && lstatSync(abs).isDirectory()) why = 'directory';
      else if (gitIn(cwd, ['cat-file', '-t', `${base}:${f}`]).stdout.trim() === 'tree') why = 'directory';
    }
    if (why) rejected.push({ path, why });
    else if (!files.includes(f)) files.push(f);
  }
  return { files, rejected };
}

export function cmdStopped({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id || !flags.agent) fail('usage: stopped <spec-dir> <task-id> --agent <worker id> [--repo <path>]');
  const dir = specDir(dirArg, flags);
  ticketOrFail(dir, id);
  const cwd = workDir(dir, flags);

  const runsDir = join(dir, 'evidence', 'runs');
  const records = (existsSync(runsDir) ? readdirSync(runsDir) : []).filter((f) => f.startsWith(`${id}-`) && f.endsWith('.json'))
    .map((f) => ({ file: join(runsDir, f), pid: Number(f.slice(id.length + 1, -5)) }))
    .filter((r) => Number.isInteger(r.pid) && r.pid > 0);
  const { killed, left, skipped } = killRunTrees(records.map((r) => r.pid), runMatcher(dir, id));
  if (!left.length) for (const r of records) rmSync(r.file, { force: true });

  let base = null;
  for (const l of read(join(dir, 'ledger.jsonl')).split('\n')) {
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (e?.type === 'task.start' && e.task === id) base = e.head ?? null;
  }
  if (!base) {
    const h = gitIn(cwd, ['rev-parse', 'HEAD']);
    if (h.status !== 0) fail(`not a git work tree: ${cwd}`);
    base = h.stdout.trim();
    process.stderr.write(`cx-exec stopped: no start commit recorded for ${id}, using HEAD ${base}\n`);
  }

  const buf = { encoding: 'buffer' };
  const diff = gitIn(cwd, ['diff', '--binary', '--no-color', '--no-ext-diff', base], buf);
  if (diff.status !== 0) fail(`git diff ${base}: ${String(diff.stderr).trim()}`);
  const parts = [diff.stdout];
  const others = gitIn(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (others.status !== 0) fail(`git ls-files: ${others.stderr.trim()}`);
  for (const f of others.stdout.split('\0').filter(Boolean)) {
    const d = gitIn(cwd, ['diff', '--no-index', '--binary', '--no-color', '--no-ext-diff', '--', '/dev/null', f], buf);
    if (d.status !== 0 && d.status !== 1) fail(`git diff --no-index ${f}: ${String(d.stderr).trim() || d.error?.message || `exit ${d.status}`}`);
    parts.push(d.stdout);
  }
  const evDir = join(dir, 'evidence');
  mkdirSync(evDir, { recursive: true });
  const re = new RegExp(`^${id.replace(/\./g, '\\.')}-stopped-(\\d+)\\.patch$`);
  const n = 1 + Math.max(0, ...readdirSync(evDir).map((f) => Number(re.exec(f)?.[1] ?? 0)));
  const patch = `evidence/${id}-stopped-${n}.patch`;
  writeFileSync(join(dir, patch), Buffer.concat(parts));

  const reasons = [];
  if (left.length) reasons.push(`processes still alive: ${left.join(' ')}; task files not reset`);
  const { files, rejected } = taskFiles(dir, id, cwd, base);
  if (rejected.length) reasons.push(`rejected task file entries, not reset: ${rejected.map((r) => `${r.path} (${r.why})`).join(', ')}`);
  if (!files.length) reasons.push(`no task files in the plan detail of ${id} (- files: line); nothing reset`);
  if (!left.length) {
    for (const f of files) {
      if (gitIn(cwd, ['cat-file', '-e', `${base}:${f}`]).status === 0) gitIn(cwd, ['restore', `--source=${base}`, '--staged', '--worktree', '--', f]);
      else {
        gitIn(cwd, ['rm', '-q', '--cached', '--ignore-unmatch', '--', f]);
        rmSync(join(cwd, f), { force: true });
      }
    }
  }
  const dirty = files.length ? [...new Set([
    ...gitIn(cwd, ['diff', '--name-only', '-z', base, '--', ...files]).stdout.split('\0'),
    ...gitIn(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...files]).stdout.split('\0'),
  ].filter(Boolean))] : [];
  if (dirty.length && !left.length) reasons.push(`task files still differ from ${base}: ${dirty.join(' ')}`);

  const ev = { type: 'task.stopped.cleaned', task: id, agent: String(flags.agent), base, killed, left, skipped, patch, files, rejected, dirty, reasons };
  appendLedger(join(dir, 'ledger.jsonl'), ev);
  const ok = !reasons.length;
  out({ ok, ...ev });
  if (!ok) process.exitCode = 1;
}
