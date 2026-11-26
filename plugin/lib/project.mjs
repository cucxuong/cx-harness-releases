import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { cxHome, isInside, normPath, samePath } from './paths.mjs';

export const PROJECTS_DIR = 'projects';
export const PROJECT_FILE = 'project.json';
export const MACHINES_DIR = 'machines';
export const FOLDERS_DIR = 'folders';
export const PROJECT_SCHEMA = 4;

const NAME = /^[A-Za-z0-9][\w.-]*$/;
export const isProjectName = (n) => typeof n === 'string' && n.length <= 64 && NAME.test(n);

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);


export function machineName(env = process.env) {
  const raw = String(env.CX_MACHINE || hostname() || '').toLowerCase();
  return raw.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'machine';
}

export const machineFile = (root = cxHome()) => join(root, MACHINES_DIR, `${machineName()}.json`);

export function readMachine(root = cxHome()) {
  const j = readJson(machineFile(root), null);
  const folders = {};
  if (isObject(j?.folders)) {
    for (const [project, map] of Object.entries(j.folders)) {
      if (!isObject(map)) continue;
      folders[project] = {};
      for (const [name, path] of Object.entries(map)) if (typeof path === 'string' && isAbsolute(path)) folders[project][name] = normPath(path);
    }
  }
  return { ...(isObject(j) ? j : {}), default: typeof j?.default === 'string' ? j.default : null, folders };
}

export function writeMachine(machine, root = cxHome()) {
  writeJson(machineFile(root), machine);
}


export const projectsRoot = (root = cxHome()) => join(root, PROJECTS_DIR);
export const projectDir = (name, root = cxHome()) => join(projectsRoot(root), name);
export const projectFile = (dir) => join(dir, PROJECT_FILE);
export const projectExists = (dir) => existsSync(projectFile(dir));

export function readProject(dir) {
  const j = readJson(projectFile(dir), null);
  return isObject(j) ? j : null;
}

export function writeProject(dir, data) {
  writeJson(projectFile(dir), data);
}

export function listProjects(root = cxHome()) {
  let names = [];
  try {
    names = readdirSync(projectsRoot(root), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { }
  return names
    .filter((n) => projectExists(projectDir(n, root)))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, path: normPath(projectDir(name, root)) }));
}

export const projectListSources = (root = cxHome()) => [projectsRoot(root), machineFile(root), ...listProjects(root).map((p) => projectFile(p.path))];

export function projectPath(name, root = cxHome()) {
  return isProjectName(name) && projectExists(projectDir(name, root)) ? normPath(projectDir(name, root)) : null;
}

export function defaultProject(root = cxHome()) {
  const d = readMachine(root).default;
  if (d && projectPath(d, root)) return d;
  const all = listProjects(root);
  return all.length === 1 ? all[0].name : null;
}

export function setDefaultProject(name, root = cxHome()) {
  writeMachine({ ...readMachine(root), default: name }, root);
}


export function readFolders(dir, root = cxHome()) {
  const list = readProject(dir)?.folders;
  const paths = readMachine(root).folders[basename(normPath(dir))] ?? {};
  return (Array.isArray(list) ? list : [])
    .filter((f) => isProjectName(f?.name))
    .map((f) => ({ name: f.name, group: typeof f.group === 'string' && f.group ? f.group : null, path: paths[f.name] ?? null }));
}

export const folderPaths = (dir, root = cxHome()) => readFolders(dir, root).map((f) => f.path).filter(Boolean);

export function folderOf(dir, path, root = cxHome()) {
  return readFolders(dir, root)
    .filter((f) => f.path && isInside(path, f.path))
    .sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

export const folderDataDir = (dir, name) => join(dir, FOLDERS_DIR, name);

export function linkFolder(dir, name, path, root = cxHome()) {
  if (!readFolders(dir, root).some((f) => f.name === name)) throw new Error(`unknown folder: ${name}`);
  const machine = readMachine(root);
  const project = basename(normPath(dir));
  machine.folders[project] = { ...machine.folders[project], [name]: normPath(path) };
  writeMachine(machine, root);
}

export function addFolder(dir, { path, name, group } = {}, root = cxHome()) {
  const project = readProject(dir);
  if (!project) throw new Error(`not a project (no ${PROJECT_FILE}): ${dir}`);
  const target = normPath(path);
  const folders = Array.isArray(project.folders) ? project.folders.filter((f) => isProjectName(f?.name)) : [];
  const known = readFolders(dir, root).find((f) => f.path && samePath(f.path, target));
  let use = known?.name;
  if (!use) {
    const base = name || basename(target).replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'folder';
    if (!isProjectName(base)) throw new Error(`invalid folder name: ${base}`);
    use = base;
    for (let n = 2; folders.some((f) => f.name === use); n++) {
      if (name) throw new Error(`folder exists: ${name}`);
      use = `${base}-${n}`;
    }
    folders.push({ name: use, group: group || null });
  } else if (group !== undefined) {
    folders.find((f) => f.name === use).group = group || null;
  }
  writeProject(dir, { ...project, folders });
  linkFolder(dir, use, target, root);
  return readFolders(dir, root).find((f) => f.name === use);
}

export function removeFolder(dir, name, root = cxHome()) {
  const project = readProject(dir);
  if (!project || !readFolders(dir, root).some((f) => f.name === name)) throw new Error(`unknown folder: ${name}`);
  writeProject(dir, { ...project, folders: project.folders.filter((f) => f?.name !== name) });
  const machine = readMachine(root);
  const key = basename(normPath(dir));
  if (machine.folders[key]) {
    delete machine.folders[key][name];
    writeMachine(machine, root);
  }
}

export function topicFolders(dir, value, root = cxHome()) {
  const names = Array.isArray(value)
    ? value
    : String(value ?? '').trim().replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const folders = dir ? readFolders(dir, root) : [];
  const paths = [];
  const unlinked = [];
  for (const n of names) {
    if (isAbsolute(n)) paths.push(normPath(n));
    else {
      const p = folders.find((f) => f.name === n)?.path;
      if (p) paths.push(p);
      else unlinked.push(n);
    }
  }
  return { paths, unlinked };
}


const sessionFile = (id) => join(cxHome(), 'state', 'sessions', `${id}.json`);

function checkSessionId(id) {
  if (!/^[\w.-]+$/.test(id) || id.includes('..')) throw new Error(`invalid session id: ${id}`);
}

export function readSession(sessionId) {
  if (!sessionId) return null;
  checkSessionId(sessionId);
  return readJson(sessionFile(sessionId), null);
}

export function setSessionProject(sessionId, name) {
  checkSessionId(sessionId);
  writeJson(sessionFile(sessionId), { ...readSession(sessionId), project: name });
}

export function resolveProject({ cwd, sessionId } = {}) {
  const all = listProjects();
  const pick = (name, via, ambiguous = []) => ({ name, path: all.find((p) => p.name === name).path, via, ambiguous });
  const session = readSession(sessionId)?.project;
  const sessionOk = session && all.some((p) => p.name === session);

  const hits = cwd ? all.filter((p) => isInside(cwd, p.path) || folderPaths(p.path).some((f) => isInside(cwd, f))).map((p) => p.name) : [];
  if (hits.length) {
    const chosen = hits.length > 1 && sessionOk && hits.includes(session) ? session : hits[0];
    return pick(chosen, 'cwd', hits.length > 1 ? hits : []);
  }
  if (sessionOk) return pick(session, 'session');
  const d = defaultProject();
  return d ? pick(d, 'default') : null;
}
