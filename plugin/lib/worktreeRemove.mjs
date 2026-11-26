import { existsSync, lstatSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const SKIP = new Set(['.git', 'node_modules']);
const LEFT_MAX = 20;

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: r.stdout ?? '', error: r.status === 0 ? null : (r.stderr || r.error?.message || 'git failed').trim() };
}

function samePath(a, b) {
  const norm = (p) => {
    const r = realpathSync.native(resolve(p));
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  try {
    return norm(a) === norm(b);
  } catch {
    return false;
  }
}

const rel = (base, p) => relative(base, p).split('\\').join('/');

function entries(dir) {
  try {
    return readdirSync(dir).map((n) => {
      const p = join(dir, n);
      try {
        return { name: n, path: p, stat: lstatSync(p) };
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function dropLink(p) {
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}

function dropLinks(dir, base, done) {
  for (const e of entries(dir)) {
    if (e.stat.isSymbolicLink()) {
      try {
        dropLink(e.path);
        done.push(rel(base, e.path));
      } catch {}
    } else if (e.stat.isDirectory() && !SKIP.has(e.name)) dropLinks(e.path, base, done);
  }
}

function prune(dir) {
  for (const e of entries(dir)) if (e.stat.isDirectory() && !e.stat.isSymbolicLink()) prune(e.path);
  try {
    rmdirSync(dir);
  } catch {}
}

function leftIn(dir, base, out) {
  for (const e of entries(dir)) {
    if (out.length >= LEFT_MAX) return;
    if (e.stat.isDirectory() && !e.stat.isSymbolicLink() && e.name !== 'node_modules') leftIn(e.path, base, out);
    else out.push(rel(base, e.path));
  }
}

const HELD_MAX = 20;

function walkRemove(dir, base, res) {
  const before = res.held.length;
  let heldInside = false;
  for (const e of entries(dir)) {
    if (e.stat.isSymbolicLink()) {
      try {
        dropLink(e.path);
        res.links.push(rel(base, e.path));
      } catch (err) {
        heldInside = true;
        if (res.held.length < HELD_MAX) res.held.push({ path: rel(base, e.path), code: err.code ?? 'ERR' });
      }
    } else if (e.stat.isDirectory()) {
      if (!walkRemove(e.path, base, res)) heldInside = true;
    } else {
      try {
        unlinkSync(e.path);
      } catch (err) {
        heldInside = true;
        if (res.held.length < HELD_MAX) res.held.push({ path: rel(base, e.path), code: err.code ?? 'ERR' });
      }
    }
  }
  if (heldInside || res.held.length > before) return false;
  try {
    rmdirSync(dir);
    return true;
  } catch (err) {
    if (res.held.length < HELD_MAX) res.held.push({ path: rel(base, dir) || '.', code: err.code ?? 'ERR' });
    return false;
  }
}

export function removeTree(dir) {
  const res = { links: [], held: [] };
  walkRemove(dir, dir, res);
  return { removed: !existsSync(dir), links: res.links, held: res.held };
}

function processesUnder(prefix) {
  const win = process.platform === 'win32';
  const dirSep = win ? '\\' : '/';
  const want = prefix.endsWith(dirSep) ? prefix : prefix + dirSep;
  try {
    if (win) {
      const script = '$p = $env:CX_WT_PREFIX; Get-CimInstance Win32_Process' +
        ' | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($p, [StringComparison]::OrdinalIgnoreCase) }' +
        ' | ForEach-Object { $_.ProcessId.ToString() + [char]9 + $_.Name }';
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CX_WT_PREFIX: want } });
      if (r.status !== 0) return [];
      return r.stdout.split(/\r?\n/).map((l) => l.split('\t')).filter((p) => p.length >= 2 && /^\d+$/.test(p[0])).map((p) => ({ pid: Number(p[0]), name: p[1].trim() }));
    }
    const r = spawnSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8' });
    if (r.status !== 0) return [];
    const out = [];
    for (const l of r.stdout.split(/\r?\n/)) {
      const m = l.match(/^\s*(\d+)\s+(.+)$/);
      if (m && m[2].startsWith(want)) out.push({ pid: Number(m[1]), name: basename(m[2].split(' ')[0]) });
    }
    return out;
  } catch {
    return [];
  }
}

function removeFolder(wt, res) {
  let prefix = resolve(wt);
  try {
    prefix = realpathSync.native(prefix);
  } catch {}
  res.held = [];
  res.processes = [];
  walkRemove(wt, wt, res);
  res.removed = !existsSync(wt);
  if (res.removed) return;
  leftIn(wt, wt, res.left);
  if (res.held.length) {
    res.processes = processesUnder(prefix);
    const procs = res.processes.length ? `; held by ${res.processes.map((p) => `${p.name} (pid ${p.pid})`).join(', ')}` : '';
    res.error = `could not delete ${res.held[0].path} (${res.held[0].code}) in ${wt}${procs}`;
  } else {
    res.error = `left in ${wt}: ${res.left.join(', ')}`;
  }
}

const norm = (p) => {
  const r = resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

function exists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function real(p) {
  try {
    return norm(realpathSync.native(resolve(p)));
  } catch {
    return null;
  }
}

function listed(repo, wt) {
  const r = git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return null;
  const want = real(wt) ?? norm(wt);
  return r.out.split(/\r?\n/).some((l) => l.startsWith('worktree ') && (real(l.slice(9).trim()) ?? norm(l.slice(9).trim())) === want);
}

function isLinkAt(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return true;
  }
}

const CLAUDE_LOCK = /^claude session .+ \(pid (\d{1,10})\)$/;
const MAX_PID = 2147483647;

function lockOf(repo, wt) {
  const r = git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return { error: r.error };
  const want = real(wt) ?? norm(wt);
  for (const block of r.out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.find((l) => l.startsWith('worktree '))?.slice(9).trim();
    if (!at || (real(at) ?? norm(at)) !== want) continue;
    const l = lines.find((x) => x === 'locked' || x.startsWith('locked '));
    return { locked: l == null ? null : l.slice(7).trim() };
  }
  return { locked: null };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function movable(path) {
  const probe = `${path}.cx-probe-${process.pid}-${Date.now()}`;
  if (exists(probe)) return { held: `probe name ${probe} exists, folder ${path} not checked` };
  try {
    renameSync(path, probe);
  } catch (err) {
    return { held: `cannot move ${path} (${err.code ?? 'ERR'}): a process holds it` };
  }
  let code = 'ERR';
  for (let i = 0; i < 5; i++) {
    try {
      renameSync(probe, path);
      return null;
    } catch (err) {
      code = err.code ?? 'ERR';
      pause(200);
    }
  }
  return { error: `folder ${path} is now at ${probe}: could not move it back (${code}); move ${probe} back to ${path} by hand` };
}

export function unlockDeadClaude(wt, repo) {
  const lock = lockOf(repo, wt);
  if (lock.error) return { unlocked: false, kept: null, error: `cannot read the lock of ${wt}: ${lock.error}` };
  if (lock.locked === null) return { unlocked: false, kept: null };
  const reason = lock.locked;
  const keep = (why) => ({ unlocked: false, kept: `kept: ${why}`, reason });
  const m = CLAUDE_LOCK.exec(reason);
  const pid = m ? Number(m[1]) : 0;
  if (!m || pid <= 0 || pid > MAX_PID) return keep(`locked: ${reason || 'no reason given'}`);
  if (alive(pid)) return keep(`locked by a live claude session (pid ${pid})`);
  const status = git(wt, ['status', '--porcelain']);
  if (!status.ok) return keep(`git status failed: ${status.error}`);
  const changes = status.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (changes.length) return keep(`uncommitted or untracked files in ${wt}: ${changes.slice(0, 5).join(', ')}`);
  const moved = movable(wt);
  if (moved?.error) return { unlocked: false, kept: null, error: moved.error, reason };
  if (moved) return keep(moved.held);
  const r = git(repo, ['worktree', 'unlock', wt]);
  if (!r.ok) return keep(`unlock failed: ${r.error}`);
  return { unlocked: true, kept: null, reason };
}

export function removeOrphanWorktree(wt, repos, id) {
  const res = { removed: false, error: null, links: [], left: [], held: [], processes: [] };
  const refuse = (error) => ({ ...res, error });
  const list = (repos ?? []).filter(Boolean);
  const idOk = typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !/[\\/]/.test(id);
  const here = real(resolve(wt, '..'));
  const layoutRepo = idOk && basename(resolve(wt)) === id && here
    ? list.find((r) => {
      const rr = real(r);
      if (!rr) return false;
      return here === real(join(resolve(rr, '..'), '.cx-wt', basename(rr)));
    })
    : null;
  if (!layoutRepo) return refuse(`${wt} is not at <parent of a repo>/.cx-wt/<repo name>/${id}: layout refused`);
  const rr = real(layoutRepo);
  const slotDir = join(resolve(rr, '..'), '.cx-wt');
  if (isLinkAt(slotDir) || isLinkAt(join(slotDir, basename(rr)))) return refuse(`${wt} is under a link or junction in .cx-wt: layout refused`);
  let st;
  try {
    st = lstatSync(wt);
  } catch {
    return refuse(`${wt} does not exist`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return refuse(`${wt} is a link or not a real directory`);
  if (exists(join(wt, '.git'))) return refuse(`${wt} has a .git entry`);
  const w = real(wt);
  for (const r of list) {
    const n = real(r);
    if (!n) continue;
    if (n === w) return refuse(`${wt} is the top level of repo ${r}`);
    if (n.startsWith(w + sep)) return refuse(`${wt} is an ancestor of repo ${r}`);
  }
  for (const r of list) {
    if (!existsSync(r)) continue;
    if (r !== layoutRepo && !exists(join(r, '.git'))) continue;
    const l = listed(r, wt);
    if (l === null) return refuse(`cannot tell whether ${wt} is registered in ${r}`);
    if (l) return refuse(`${wt} is still registered in git worktree list of ${r}`);
  }
  removeFolder(wt, res);
  return res;
}

export function removeWorktree(wt, main) {
  const res = { removed: false, dirty: false, error: null, links: [], left: [], held: [], processes: [] };
  const info = git(wt, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  if (!info.ok) return { ...res, error: info.error };
  const [top, gitDir, common] = info.out.trim().split(/\r?\n/);
  if (!samePath(top, wt) || samePath(gitDir, common)) return { ...res, error: `${wt} is not a linked worktree` };
  const status = git(wt, ['status', '--porcelain']);
  if (!status.ok) return { ...res, error: status.error };
  const changes = status.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (changes.length) return { ...res, dirty: true, error: `uncommitted changes in ${wt}: ${changes.slice(0, 5).join(', ')}` };
  dropLinks(wt, wt, res.links);
  const r = git(main, ['worktree', 'remove', wt]);
  if (r.ok && existsSync(wt)) {
    dropLinks(wt, wt, res.links);
    prune(wt);
  }
  res.removed = !existsSync(wt);
  if (!res.removed && !r.ok && !exists(join(wt, '.git')) && listed(main, wt) === false) {
    removeFolder(wt, res);
    return res;
  }
  if (!res.removed) {
    leftIn(wt, wt, res.left);
    res.error = r.error ?? `left in ${wt}: ${res.left.join(', ')}`;
  }
  return res;
}
