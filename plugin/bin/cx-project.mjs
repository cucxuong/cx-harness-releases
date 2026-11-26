import { cpSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cxHome, normPath } from '../lib/paths.mjs';
import { ensureMigrated, migrateRoot, pendingMove, runMigrations } from '../lib/migrate.mjs';
import { moveWorkspaces, workspaceName } from '../lib/projectMove.mjs';
import {
  PROJECT_SCHEMA, addFolder, defaultProject, isProjectName, linkFolder, listProjects, projectDir, projectExists, projectPath, projectsRoot,
  readFolders, readMachine, readProject, resolveProject, setDefaultProject, setSessionProject, writeMachine, writeProject,
} from '../lib/project.mjs';

const BUILTIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'project');
const MIGRATE_HINT = 'this data root still lists workspaces the old way: run `cx-project migrate` (add --dry-run to see what it moves)';

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') flags['dry-run'] = true;
    else if (argv[i] === '--copy') flags.copy = true;
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

const out = (s) => process.stdout.write(s + '\n');
function fail(msg) {
  process.stderr.write(`cx-project: ${msg}\n`);
  process.exit(1);
}

function findTemplate(t) {
  for (const base of [join(cxHome(), 'templates', 'project'), BUILTIN]) {
    if (existsSync(join(base, t))) return join(base, t);
  }
  return null;
}

function accountIds() {
  let list = [];
  try {
    list = JSON.parse(readFileSync(join(cxHome(), 'app', 'profiles.json'), 'utf8')).profiles;
  } catch { }
  return new Set(['default', ...(Array.isArray(list) ? list : []).map((p) => p?.id).filter((id) => typeof id === 'string')]);
}

function checkAccount(id) {
  if (id === undefined) return;
  if (!id || !accountIds().has(id)) fail(`unknown account: ${id}`);
}

function current(flags, name) {
  if (name) {
    const path = projectPath(name);
    if (!path) fail(`unknown project: ${name}`);
    return { name, path };
  }
  const p = resolveProject({ cwd: process.cwd(), sessionId: flags.session });
  if (!p) fail(pendingMove() ? `no project resolved; ${MIGRATE_HINT}` : 'no project resolved');
  return p;
}

function cmdList() {
  const def = defaultProject();
  const projects = listProjects().map((p) => {
    const about = readProject(p.path)?.about;
    return { name: p.name, path: p.path, default: p.name === def, ...(typeof about === 'string' && about && { about }), folders: readFolders(p.path) };
  });
  out(JSON.stringify({ projects, ...(pendingMove() && { migrate: MIGRATE_HINT }) }));
}

function cmdCurrent({ flags }) {
  const r = current(flags);
  const migrated = ensureMigrated(r.path, flags.session);
  out(JSON.stringify(migrated ? { ...r, migrated } : r));
}

function cmdUse({ pos, flags }) {
  const [name] = pos;
  if (!name || !flags.session) fail('usage: use <name> --session <id>');
  if (!projectPath(name)) fail(`unknown project: ${name}`);
  setSessionProject(flags.session, name);
  out(JSON.stringify({ ok: true, session: flags.session, project: name }));
}

function cmdNew({ pos, flags }) {
  const [name] = pos;
  if (!isProjectName(name)) fail('usage: new <name> [--template t] [--account id] [--kind home|work]');
  checkAccount(flags.account);
  if (flags.kind !== undefined && !['home', 'work'].includes(flags.kind)) fail(`unknown kind: ${flags.kind}`);
  const dest = projectDir(name);
  if (existsSync(dest)) fail(`project exists: ${name}`);
  const template = flags.template || 'default';
  const src = findTemplate(template);
  if (!src) fail(`unknown template: ${template}`);

  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
  writeProject(dest, {
    schemaVersion: PROJECT_SCHEMA, name, template,
    ...(flags.kind && { kind: flags.kind }), ...(flags.account && { account: flags.account }),
    folders: [],
  });
  const stored = readMachine().default;
  if (!stored || !projectPath(stored)) setDefaultProject(name);
  out(JSON.stringify({ ok: true, created: name, path: normPath(dest) }));
}

function cmdRm({ pos }) {
  const [name] = pos;
  const path = name && projectPath(name);
  if (!path) fail(`unknown project: ${name ?? ''}`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const trash = join(cxHome(), 'trash', `${name}-${stamp}`);
  mkdirSync(dirname(trash), { recursive: true });
  try {
    renameSync(path, trash);
  } catch (e) {
    fail(`${path} cannot be moved (${e.code ?? e.message}); close the sessions and terminals that have it open`);
  }
  const machine = readMachine();
  delete machine.folders[name];
  if (machine.default === name) machine.default = null;
  writeMachine(machine);
  out(JSON.stringify({ ok: true, removed: name, moved_to: normPath(trash) }));
}

function cmdAddFolder({ pos, flags }) {
  const p = current(flags, flags.project);
  const path = normPath(pos[0] || process.cwd());
  if (!existsSync(path)) fail(`no such folder: ${path}`);
  let f;
  try {
    f = addFolder(p.path, { path, name: flags.name, group: flags.group });
  } catch (e) {
    fail(e.message);
  }
  out(JSON.stringify({ ok: true, folder: f.name, path: f.path, group: f.group, project: p.name }));
}

function cmdFolder({ pos, flags }) {
  const [name] = pos;
  const p = current(flags, flags.project);
  if (!name && !flags.path) return out(JSON.stringify({ project: p.name, folders: readFolders(p.path) }));
  if (!name || !flags.path) fail('usage: folder [<name> --path <dir>] [--project p]');
  const path = normPath(flags.path);
  if (!existsSync(path)) fail(`no such folder: ${path}`);
  try {
    linkFolder(p.path, name, path);
  } catch (e) {
    fail(e.message);
  }
  out(JSON.stringify({ ok: true, folder: name, path, project: p.name }));
}

function cmdImport({ pos, flags }) {
  if (!pos[0]) fail('usage: import <path> [--name n] [--dry-run] [--copy]');
  const path = resolve(pos[0]);
  if (projectExists(path)) fail(`${path} is a project already: move the folder into ${normPath(projectsRoot())}`);
  const name = flags.name || workspaceName(path) || basename(path);
  let r;
  try {
    r = moveWorkspaces(cxHome(), { entries: [{ name, path }], dryRun: 'dry-run' in flags, copy: Boolean(flags.copy), prepare: (ws) => runMigrations(ws) });
  } catch (e) {
    fail(e.message);
  }
  if (r.skipped.length) fail(`${path}: ${r.skipped[0].reason}`);
  out(JSON.stringify(r));
}

function cmdMigrate({ pos, flags }) {
  const dryRun = 'dry-run' in flags;
  let root = null;
  try {
    root = migrateRoot(cxHome(), { dryRun, copy: Boolean(flags.copy) });
  } catch (e) {
    fail(e.message);
  }
  if (pos[0] && !projectPath(pos[0]) && !(dryRun && root?.moves?.some((m) => m.name === pos[0]))) fail(`unknown project: ${pos[0]}`);
  const projects = {};
  for (const p of listProjects()) {
    if (pos[0] && p.name !== pos[0]) continue;
    projects[p.name] = runMigrations(p.path, { dryRun });
  }
  out(JSON.stringify({ ...(root && { root }), projects }));
}

const ABOUT_MAX = 200;
function cmdAbout({ pos, flags }) {
  if (pos.length !== 1) fail('usage: about "<text>" [--project p]');
  const text = pos[0].trim();
  if (/[\r\n]/.test(text)) fail('about is one line');
  if (text.length > ABOUT_MAX) fail(`about is at most ${ABOUT_MAX} characters (got ${text.length})`);
  const p = current(flags, flags.project);
  const { about: _old, ...rest } = readProject(p.path) ?? {};
  writeProject(p.path, text ? { ...rest, about: text } : rest);
  out(JSON.stringify({ ok: true, project: p.name, about: text || null }));
}

const commands = {
  list: cmdList, current: cmdCurrent, use: cmdUse, new: cmdNew, rm: cmdRm, import: cmdImport, migrate: cmdMigrate, 'add-folder': cmdAddFolder, folder: cmdFolder, about: cmdAbout,
};
const [cmd, ...rest] = process.argv.slice(2);
if (!commands[cmd]) fail(`usage: cx-project <${Object.keys(commands).join('|')}>`);
commands[cmd](parseArgs(rest));
