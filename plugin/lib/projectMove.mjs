import {
  cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { finishBackup, revertBackup, startBackup } from './backup.mjs';
import { cxHome, isInside, normPath, samePath } from './paths.mjs';
import {
  FOLDERS_DIR, PROJECT_FILE, PROJECT_SCHEMA, isProjectName, machineFile, machineName, projectDir, projectsRoot, readMachine, writeJson,
} from './project.mjs';
import { setTopicFields, topicDirs, topicFm } from './topic.mjs';

export const MOVE = 'workspaces-into-root';
const REGISTRY = 'workspaces.json';
const WS_FILE = 'workspace.json';
const WS_FOLDERS = 'projects.json';
const WS_FOLDER_DATA = 'projects';
const UNMOVED = ['state', 'unmoved-workspaces.json'];

const readJson = (file, fallback) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
};
const rel = (root, p) => normPath(p).slice(normPath(root).length + 1).split('\\').join('/');
const volume = (p) => parse(resolve(p)).root.toLowerCase();

export const pendingMove = (root = cxHome()) => existsSync(join(root, REGISTRY));

function readRegistry(root) {
  const r = readJson(join(root, REGISTRY), {});
  const workspaces = Object.entries(r?.workspaces ?? {}).map(([name, w]) => ({
    name,
    path: typeof w?.path === 'string' && w.path ? normPath(isAbsolute(w.path) ? w.path : resolve(root, w.path)) : null,
  }));
  return { default: typeof r?.default === 'string' ? r.default : null, workspaces };
}

export const workspaceName = (path) => { const n = readJson(join(path, WS_FILE), null)?.name; return typeof n === 'string' && n ? n : null; };

const folderEntries = (value) => String(value ?? '').trim().replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);

const asPath = (entry) => {
  const e = /^[A-Za-z]:[^\\/]/.test(entry) ? `${entry.slice(0, 2)}/${entry.slice(2)}` : entry;
  return isAbsolute(e) ? normPath(e) : null;
};

const safeName = (s) => String(s ?? '').replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64);

function planFolders(ws) {
  const out = [];
  const taken = new Set();
  const add = (path, wanted, group, old) => {
    if (out.some((f) => samePath(f.path, path))) return;
    const base = safeName(wanted) || safeName(basename(path)) || 'folder';
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
    taken.add(name.toLowerCase());
    out.push({ name, old, group: typeof group === 'string' && group ? group : null, path: normPath(path) });
  };
  const listed = readJson(join(ws, WS_FOLDERS), {});
  for (const [path, info] of Object.entries(listed && typeof listed === 'object' ? listed : {})) {
    if (isAbsolute(path)) add(path, info?.name, info?.group, typeof info?.name === 'string' ? info.name : null);
  }
  for (const dir of topicDirs(ws)) {
    for (const e of folderEntries(topicFm(dir).folders).map(asPath)) if (e) add(e, basename(e), null, null);
  }
  return out;
}

export function planMove(root = cxHome(), { copy = false, entries } = {}) {
  const reg = entries ? { default: null, workspaces: entries.map((e) => ({ name: e.name, path: normPath(e.path) })) } : readRegistry(root);
  const moves = [];
  const skipped = [];
  const errors = [];
  const seen = new Map();
  for (const w of reg.workspaces) {
    if (!w.path || !existsSync(w.path)) { skipped.push({ name: w.name, path: w.path, reason: 'the folder is not on this machine' }); continue; }
    if (!existsSync(join(w.path, WS_FILE))) { skipped.push({ name: w.name, path: w.path, reason: `no ${WS_FILE} in the folder` }); continue; }
    if (!isProjectName(w.name)) { errors.push(`${w.name}: not a valid project name (a letter or digit first, then letters, digits, _ . -)`); continue; }
    const key = w.name.toLowerCase();
    if (seen.has(key)) { errors.push(`${w.name}: same project name as ${seen.get(key)}`); continue; }
    seen.set(key, w.name);
    const to = normPath(projectDir(w.name, root));
    const here = samePath(w.path, to);
    if (!here && existsSync(to)) errors.push(`${w.name}: ${to} exists`);
    if (!here && isInside(root, w.path)) errors.push(`${w.name}: the data root is inside ${w.path}`);
    if (!here && isInside(to, w.path)) errors.push(`${w.name}: ${to} is inside ${w.path}`);
    for (const taken of [PROJECT_FILE, FOLDERS_DIR]) if (existsSync(join(w.path, taken))) errors.push(`${w.name}: ${join(w.path, taken)} exists`);
    moves.push({ name: w.name, from: w.path, to, mode: here ? 'none' : copy || volume(w.path) !== volume(to) ? 'copy' : 'rename', folders: planFolders(w.path) });
  }
  return { default: reg.default, moves, skipped, errors };
}


function listing(dir) {
  const out = new Map();
  const walk = (d, prefix) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const abs = join(d, e.name);
      const key = prefix ? `${prefix}/${e.name}` : e.name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) out.set(key, `link:${readlinkSync(abs)}`);
      else if (st.isDirectory()) { out.set(key, 'dir'); walk(abs, key); }
      else out.set(key, `file:${st.size}:${createHash('sha256').update(readFileSync(abs)).digest('hex')}`);
    }
  };
  walk(dir, '');
  return out;
}

export function compareFolders(a, b) {
  const la = listing(a);
  const lb = listing(b);
  const diff = [];
  for (const [k, v] of la) if (lb.get(k) !== v) diff.push(k);
  for (const k of lb.keys()) if (!la.has(k)) diff.push(k);
  return diff;
}

function moveFolder(from, to, copy) {
  mkdirSync(dirname(to), { recursive: true });
  if (!copy) {
    try {
      renameSync(from, to);
      return 'rename';
    } catch (e) {
      if (e.code !== 'EXDEV') throw new Error(`${from} cannot be moved (${e.code ?? e.message}); close the sessions and terminals that have it open`);
    }
  }
  try {
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false });
    const diff = compareFolders(from, to);
    if (diff.length) throw new Error(`the copy of ${from} differs from the source in ${diff.length} entries (first: ${diff[0]})`);
  } catch (e) {
    rmSync(to, { recursive: true, force: true });
    throw e;
  }
  return 'copy';
}

function moveBack(m) {
  if (m.done === 'rename') renameSync(m.to, m.from);
  else if (m.done === 'copy') rmSync(m.to, { recursive: true, force: true, maxRetries: 3 });
}


function rebase(value, from, to) {
  if (typeof value === 'string') {
    if (!isAbsolute(value) || !isInside(value, from)) return [value, false];
    return [normPath(join(to, normPath(value).slice(normPath(from).length))), true];
  }
  if (Array.isArray(value)) {
    let any = false;
    const out = value.map((v) => { const [n, c] = rebase(v, from, to); any ||= c; return n; });
    return [out, any];
  }
  if (value && typeof value === 'object') {
    let any = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) { const [n, c] = rebase(v, from, to); any ||= c; out[k] = n; }
    return [out, any];
  }
  return [value, false];
}

function moveSessions(root, pairs, keyFrom, keyTo) {
  const dir = join(root, 'state', 'sessions');
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const file = join(dir, f);
    let j = readJson(file, null);
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue;
    let changed = false;
    for (const [from, to] of pairs) { const [next, c] = rebase(j, from, to); j = next; changed ||= c; }
    if (keyFrom in j) {
      const { [keyFrom]: choice, ...rest } = j;
      j = { ...rest, [keyTo]: choice };
      changed = true;
    }
    if (!changed) continue;
    writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
    n++;
  }
  return n;
}


const topicsWithPaths = (dir) => topicDirs(dir).filter((t) => folderEntries(topicFm(t).folders).some(asPath));

function convertedFiles(root, m) {
  return [WS_FILE, WS_FOLDERS, PROJECT_FILE].map((f) => join(m.to, f)).concat(topicsWithPaths(m.to).map((t) => join(t, 'topic.md'))).map((p) => rel(root, p));
}

function convertProject(m, machine) {
  const ws = readJson(join(m.to, WS_FILE), {});
  const { profile, schemaVersion: _old, ...rest } = ws && typeof ws === 'object' ? ws : {};
  const project = {
    ...rest,
    schemaVersion: PROJECT_SCHEMA,
    name: m.name,
    ...(typeof profile === 'string' && profile ? { account: profile } : {}),
    folders: m.folders.map((f) => ({ name: f.name, group: f.group })),
  };
  const renames = (m.renames = []);
  const oldData = join(m.to, WS_FOLDER_DATA);
  if (existsSync(oldData) && lstatSync(oldData).isDirectory()) {
    const names = readdirSync(oldData);
    mkdirSync(join(m.to, FOLDERS_DIR), { recursive: true });
    for (const old of names) {
      const next = m.folders.find((f) => f.old === old)?.name ?? old;
      renameSync(join(oldData, old), join(m.to, FOLDERS_DIR, next));
      renames.push({ old, next });
    }
    rmdirSync(oldData);
  }
  for (const t of topicsWithPaths(m.to)) {
    const names = folderEntries(topicFm(t).folders).map((e) => (asPath(e) ? m.folders.find((f) => samePath(f.path, asPath(e)))?.name ?? e : e));
    setTopicFields(t, { folders: `[${names.join(', ')}]` });
  }
  writeJson(join(m.to, PROJECT_FILE), project);
  rmSync(join(m.to, WS_FILE), { force: true });
  rmSync(join(m.to, WS_FOLDERS), { force: true });
  machine.folders[m.name] = Object.fromEntries(m.folders.map((f) => [f.name, f.path]));
}

function unconvertData(to, renames) {
  const data = join(to, FOLDERS_DIR);
  if (!renames?.length || !existsSync(data)) return;
  mkdirSync(join(to, WS_FOLDER_DATA), { recursive: true });
  for (const r of renames) if (existsSync(join(data, r.next))) renameSync(join(data, r.next), join(to, WS_FOLDER_DATA, r.old));
  try { rmdirSync(data); } catch { }
}

export function moveWorkspaces(root = cxHome(), { dryRun = false, copy = false, prepare = () => {}, entries } = {}) {
  const plan = planMove(root, { copy, entries });
  if (dryRun) return { dryRun: true, ...plan };
  if (plan.errors.length) throw new Error(`nothing was moved: ${plan.errors.join('; ')}`);
  const lock = join(root, '.migrating');
  try {
    mkdirSync(lock);
  } catch (e) {
    throw new Error(e.code === 'EEXIST' ? `another migration of ${root} is running (remove ${lock} if none is)` : e.message);
  }
  const done = [];
  let backup = null;
  try {
    for (const m of plan.moves) prepare(m.from);
    for (const m of plan.moves) m.folders = planFolders(m.from);
    for (const m of plan.moves) {
      if (m.mode !== 'none') m.done = moveFolder(m.from, m.to, m.mode === 'copy');
      done.push(m);
    }
    const machine = readMachine(root);
    const rootFiles = entries ? [] : [REGISTRY, UNMOVED.join('/')];
    backup = startBackup(root, [...rootFiles, rel(root, machineFile(root)), ...plan.moves.flatMap((m) => convertedFiles(root, m))], { source: `migrate:${MOVE}` });
    for (const m of plan.moves) {
      m.topics = topicDirs(m.to).length;
      convertProject(m, machine);
    }
    if (plan.default && plan.moves.some((m) => m.name === plan.default)) machine.default = plan.default;
    writeJson(machineFile(root), machine);
    if (!entries) {
      if (plan.skipped.length) writeJson(join(root, ...UNMOVED), { workspaces: plan.skipped });
      rmSync(join(root, REGISTRY));
    }
  } catch (e) {
    const notes = [];
    let restored = true;
    if (backup) {
      for (const m of done) { try { unconvertData(m.to, m.renames); } catch (x) { notes.push(x.message); } }
      try {
        const undo = revertBackup(root, finishBackup(backup).id, { force: true });
        if (undo.ok) rmSync(backup.dir, { recursive: true, force: true });
        else { restored = false; notes.push(`${undo.error}; backup ${backup.id} is kept and the folders stay in ${projectsRoot(root)}`); }
      } catch (x) { restored = false; notes.push(`${x.message}; backup ${backup.id} is kept and the folders stay in ${projectsRoot(root)}`); }
    }
    if (restored) for (const m of done.reverse()) { try { moveBack(m); } catch (x) { notes.push(`${m.to} was not moved back to ${m.from}: ${x.message}`); } }
    rmdirSync(lock);
    throw new Error(`${e.message}${notes.length ? ` (while undoing: ${notes.join('; ')})` : ''}`);
  }
  const sessions = moveSessions(root, plan.moves.filter((m) => m.mode !== 'none').map((m) => [m.from, m.to]), 'workspace', 'project');
  for (const cache of ['queue-cache.json', 'conventions-cache.json']) rmSync(join(root, 'state', cache), { force: true });
  const moved = plan.moves.map((m) => ({
    name: m.name,
    from: m.from,
    to: m.to,
    mode: m.done ?? 'none',
    folders: Object.fromEntries(m.folders.map((f) => [f.name, f.path])),
    topics: m.topics,
    renames: m.renames,
  }));
  const id = finishBackup(backup, { moves: moved, skipped: plan.skipped, machine: machineName(), default: plan.default }).id;
  const sourcesLeft = [];
  for (const m of plan.moves) {
    if (m.done !== 'copy') continue;
    try { rmSync(m.from, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { sourcesLeft.push({ path: m.from, error: e.message }); }
    if (existsSync(m.from) && !sourcesLeft.some((s) => s.path === m.from)) sourcesLeft.push({ path: m.from, error: 'still there' });
  }
  const oldHome = join(root, 'workspaces');
  try { if (existsSync(oldHome) && !readdirSync(oldHome).length) rmdirSync(oldHome); } catch { }
  rmdirSync(lock);
  return { moved: moved.map(({ renames: _r, ...m }) => m), skipped: plan.skipped, backup: id, sessions, ...(sourcesLeft.length && { sourcesLeft }) };
}


const manifestOf = (backupFiles) => readJson(join(backupFiles, '..', 'manifest.json'), {});

export function planUndoMove(root, backupFiles) {
  const man = manifestOf(backupFiles);
  const moves = Array.isArray(man.moves) ? man.moves : [];
  const blocked = [];
  const free = (p) => !existsSync(p) || (lstatSync(p).isDirectory() && !readdirSync(p).length);
  for (const m of moves) {
    if (!existsSync(m.to)) blocked.push(`${m.to} is gone`);
    else if (m.mode !== 'none' && !free(m.from)) blocked.push(`${m.from} exists`);
  }
  let all = [];
  try { all = readdirSync(projectsRoot(root)); } catch { }
  const kept = all.filter((n) => !moves.some((m) => m.name === n));
  const machine = readMachine(root);
  return { moves, blocked, kept, folders: machine.folders };
}

export function applyUndoMove(root, plan) {
  for (const m of plan.moves) {
    unconvertData(m.to, m.renames);
    const paths = { ...m.folders, ...plan.folders[m.name] };
    for (const t of topicDirs(m.to)) {
      const entries = folderEntries(topicFm(t).folders);
      if (!entries.some((e) => !isAbsolute(e) && paths[e])) continue;
      setTopicFields(t, { folders: `[${entries.map((e) => (!isAbsolute(e) && paths[e] ? paths[e].split('\\').join('/') : e)).join(', ')}]` });
    }
  }
  for (const m of plan.moves) {
    if (m.mode === 'none') continue;
    if (existsSync(m.from)) rmdirSync(m.from);
    const how = moveFolder(m.to, m.from, false);
    if (how === 'copy') rmSync(m.to, { recursive: true, force: true, maxRetries: 3 });
  }
  moveSessions(root, plan.moves.filter((m) => m.mode !== 'none').map((m) => [m.to, m.from]), 'project', 'workspace');
  for (const d of [projectsRoot(root), dirname(machineFile(root))]) {
    try { if (existsSync(d) && !readdirSync(d).length) rmdirSync(d); } catch { }
  }
  return plan.moves.map((m) => m.name);
}
