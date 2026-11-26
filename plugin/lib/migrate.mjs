import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { projectExists, projectFile, readSession, writeJson } from './project.mjs';
import { applyUndoMove, MOVE, moveWorkspaces, pendingMove, planUndoMove } from './projectMove.mjs';
import { cxHome } from './paths.mjs';
import { backupsDir, findBackupRoot, finishBackup, revertBackup, startBackup } from './backup.mjs';
import { convertWorkspace, planRestore, planWorkspace, restoreWorkspace, sourceFiles } from './specConvert.mjs';

const keep = (ws, dir) => {
  const d = join(ws, dir);
  const made = !existsSync(d);
  mkdirSync(d, { recursive: true });
  const k = join(d, '.gitkeep');
  if (!existsSync(k)) writeFileSync(k, '');
  return made;
};

export const MIGRATIONS = [
  {
    name: 'add-proposals-and-runs', from: 1, to: 2,
    files: ['proposals/.gitkeep', 'ledger/runs/.gitkeep'],
    run(ws) {
      for (const d of ['proposals', 'ledger/runs']) keep(ws, d);
    },
  },
  {
    name: 'specs-to-topics', from: 2, to: 3,
    files: (ws) => sourceFiles(ws),
    check: (ws) => planWorkspace(ws).map((s) => ({ id: s.id, converted: s.converted, tickets: s.tickets.length, lost: s.lost })),
    run: (ws) => convertWorkspace(ws),
    undo: { plan: (ws, backupFiles) => planRestore(ws, backupFiles), apply: (ws, plan) => restoreWorkspace(ws, plan.ids) },
  },
  {
    name: MOVE, from: 3, to: 4, root: true,
    undo: { plan: (root, backupFiles) => planUndoMove(root, backupFiles), apply: (root, plan) => applyUndoMove(root, plan) },
  },
];

const filesOf = (m, ws) => (typeof m.files === 'function' ? m.files(ws) : m.files);

const wsFile = (ws) => (projectExists(ws) ? projectFile(ws) : join(ws, 'workspace.json'));
export function readVersion(ws) {
  try {
    return JSON.parse(readFileSync(wsFile(ws), 'utf8')).schemaVersion ?? 1;
  } catch {
    return null;
  }
}
export const latestVersion = () => MIGRATIONS.at(-1).to;

export function pendingMigrations(ws, name) {
  const v = readVersion(ws);
  if (v === null) return [];
  return MIGRATIONS.filter((m) => !m.root && m.from >= v && (!name || m.name === name));
}

export function runMigrations(ws, { name, dryRun = false } = {}) {
  const todo = pendingMigrations(ws, name);
  const result = { from: readVersion(ws), applied: [], committed: false, committedMigrations: [], pending: todo.map((m) => m.name), dryRun };
  if (dryRun) {
    const checks = Object.fromEntries(todo.filter((m) => m.check).map((m) => [m.name, m.check(ws)]));
    return Object.keys(checks).length ? { ...result, checks } : result;
  }
  if (!todo.length) return { ...result, to: result.from };
  const lock = join(ws, '.migrating');
  try {
    mkdirSync(lock);
  } catch (e) {
    throw new Error(e.code === 'EEXIST' ? `another migration of ${ws} is running (remove ${lock} if none is)` : e.message);
  }
  let backup = null;
  try {
    backup = startBackup(ws, [basename(wsFile(ws)), ...todo.flatMap((m) => filesOf(m, ws))], { source: `migrate:${todo.map((m) => m.name).join(',')}` });
    for (const m of todo) {
      m.run(ws);
      const j = JSON.parse(readFileSync(wsFile(ws), 'utf8'));
      j.schemaVersion = m.to;
      writeJson(wsFile(ws), j);
      result.applied.push(m.name);
    }
  } catch (e) {
    if (backup && e && typeof e === 'object') e.backup = finishBackup(backup).id;
    throw e;
  } finally {
    rmdirSync(lock);
  }
  result.backup = finishBackup(backup).id;
  result.to = readVersion(ws);
  result.pending = [];
  return result;
}

export function migrateRoot(root = cxHome(), { dryRun = false, copy = false } = {}) {
  if (!pendingMove(root)) return null;
  return moveWorkspaces(root, { dryRun, copy, prepare: (ws) => runMigrations(ws) });
}

export { pendingMove };

export function ensureMigrated(ws, sessionId) {
  try {
    if (readVersion(ws) === null || readVersion(ws) >= latestVersion()) return null;
    if (sessionId && readSession(sessionId)?.migrationChecked === ws) return null;
  } catch {
    return null;
  }
  let r;
  try {
    r = runMigrations(ws);
  } catch (e) {
    r = { error: e.message, ...(e.backup && { backup: e.backup }) };
  }
  try {
    if (sessionId) writeJson(join(cxHome(), 'state', 'sessions', `${sessionId}.json`), { ...readSession(sessionId), migrationChecked: ws });
  } catch { }
  return r;
}

export function revertMigration(root, id, { force = false } = {}) {
  if (!findBackupRoot(id, [root])) return revertBackup(root, id, { force });
  const dir = join(backupsDir(root), id);
  const source = String(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))?.source ?? '');
  const names = source.startsWith('migrate:') ? source.slice('migrate:'.length).split(',') : [];
  const undos = names.map((n) => MIGRATIONS.find((m) => m.name === n)).filter((m) => m?.undo).reverse();
  const plans = undos.map((m) => ({ m, plan: m.undo.plan(root, join(dir, 'files')) }));
  const blocked = plans.flatMap((p) => p.plan.blocked ?? []);
  if (blocked.length) return { ok: false, id, blocked, error: `cannot go back: ${blocked.join(', ')}` };
  const changed = plans.flatMap((p) => p.plan.changed ?? []);
  if (changed.length && !force) {
    return { ok: false, id, changed, error: `changed since the migration: ${changed.join(', ')} (--force goes back and drops those changes)` };
  }
  const r = revertBackup(root, id, { force });
  if (!r.ok || !undos.length) return r;
  for (const { m, plan } of plans) m.undo.apply(root, plan);
  const kept = plans.flatMap((p) => p.plan.kept ?? []);
  return { ...r, undone: undos.map((m) => m.name), ...(kept.length && { kept }) };
}
