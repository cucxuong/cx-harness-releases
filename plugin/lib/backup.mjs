import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { append } from './ledger.mjs';
import { cxHome, isInside, samePath } from './paths.mjs';
import { frontmatter } from './specdoc.mjs';
import { listProjects } from './project.mjs';

export const PRUNE_DAYS = 90;
const DAY = 864e5;
const ID_RE = /^[\w.-]+$/;

export const backupsDir = (root) => join(root, 'evolve', 'backups');
const sha = (file) => {
  if (!existsSync(file)) return null;
  return statSync(file).isFile() ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'not-a-file';
};
const relPath = (root, f) => relative(root, isAbsolute(f) ? f : join(root, f)).split(sep).join('/');

function checkPath(root, path) {
  const p = String(path ?? '');
  const bad = p === '' || isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..')
    || !isInside(resolve(root, p), root) || samePath(resolve(root, p), root);
  if (bad) throw new Error(`backup: ${p} is outside ${root}`);
  return join(root, p);
}

export function rootFor(path, wsPath) {
  if (wsPath && isInside(path, wsPath)) return wsPath;
  if (isInside(path, cxHome())) return cxHome();
  return null;
}

function makeDir(root, now) {
  const base = backupsDir(root);
  mkdirSync(base, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  for (;;) {
    const id = `${stamp}-${randomBytes(3).toString('hex')}`;
    try {
      mkdirSync(join(base, id));
      return { id, dir: join(base, id) };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

export function startBackup(root, files, { source, now = new Date() } = {}) {
  const paths = [...new Set(files.map((f) => relPath(root, f)))];
  for (const p of paths) checkPath(root, p);
  const { id, dir } = makeDir(root, now);
  try {
    const entries = paths.map((path) => {
      const abs = join(root, path);
      const existed = existsSync(abs);
      if (existed) {
        mkdirSync(dirname(join(dir, 'files', path)), { recursive: true });
        copyFileSync(abs, join(dir, 'files', path));
      }
      return { path, existed, sha256Before: existed ? sha(abs) : null };
    });
    return { root, id, dir, source: source ?? null, created: now.toISOString(), entries };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export function finishBackup(h, extra = {}) {
  const files = h.entries.map((e) => ({ ...e, sha256After: sha(join(h.root, e.path)) }));
  const manifest = { ...extra, id: h.id, created: h.created, source: h.source, files };
  writeFileSync(join(h.dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  append(join(h.root, 'ledger', 'events.jsonl'), { type: 'evolve.backup', backup: h.id, source: h.source, files: files.map((f) => f.path) });
  const pruned = pruneBackups(h.root, { now: Date.parse(h.created) });
  return { id: h.id, manifest, pruned };
}

export function discardBackup(h) {
  rmSync(h.dir, { recursive: true, force: true });
}

function referencedBackups(root) {
  const dirs = [join(root, 'proposals')];
  if (samePath(root, cxHome())) {
    for (const p of listProjects()) dirs.push(join(p.path, 'proposals'));
  }
  const ids = new Set();
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (!/^P\d+-.+\.md$/.test(f)) continue;
      try {
        const fm = frontmatter(readFileSync(join(d, f), 'utf8'));
        if (fm?.status === 'applied' && fm.backup) ids.add(fm.backup);
      } catch { }
    }
  }
  return ids;
}

export function pruneBackups(root, { now = Date.now(), days = PRUNE_DAYS } = {}) {
  const base = backupsDir(root);
  if (!existsSync(base)) return [];
  let refs = null;
  const pruned = [];
  for (const id of readdirSync(base)) {
    const dir = join(base, id);
    if (!ID_RE.test(id) || !statSync(dir).isDirectory()) continue;
    let at;
    try {
      at = Date.parse(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).created);
    } catch {
      at = NaN;
    }
    if (!Number.isFinite(at)) {
      at = statSync(dir).mtimeMs;
      if (Date.now() - at < DAY) continue;
    }
    if (now - at <= days * DAY) continue;
    refs ??= referencedBackups(root);
    if (refs.has(id)) continue;
    rmSync(dir, { recursive: true, force: true });
    pruned.push(id);
  }
  return pruned;
}

export function findBackupRoot(id, roots) {
  if (!ID_RE.test(String(id))) return null;
  return roots.find((r) => r && existsSync(join(backupsDir(r), id, 'manifest.json'))) ?? null;
}

export function revertBackup(root, id, { force = false } = {}) {
  if (!ID_RE.test(String(id))) throw new Error(`bad backup id: ${id}`);
  const dir = join(backupsDir(root), id);
  const file = join(dir, 'manifest.json');
  if (!existsSync(file)) throw new Error(`backup not found: ${id}`);
  const m = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(m?.files)) throw new Error(`backup ${id}: manifest has no files list`);
  const files = m.files.map((f) => ({ ...f, abs: checkPath(root, f?.path), src: checkPath(join(dir, 'files'), f?.path) }));
  const missing = files.filter((f) => f.existed && !existsSync(f.src)).map((f) => f.path);
  if (missing.length) return { ok: false, id, missing, error: `backup ${id} is missing copies of: ${missing.join(', ')}` };
  const changed = files.filter((f) => sha(f.abs) !== f.sha256After).map((f) => f.path);
  if (changed.length && !force) {
    return { ok: false, id, changed, error: `files changed since backup ${id}: ${changed.join(', ')} (--force restores anyway)` };
  }
  const restored = [];
  for (const f of files) {
    try {
      if (f.existed && sha(f.abs) === f.sha256Before) { restored.push(f.path); continue; }
      if (f.existed) {
        mkdirSync(dirname(f.abs), { recursive: true });
        copyFileSync(f.src, f.abs);
      } else rmSync(f.abs, { force: true });
    } catch (e) {
      return { ok: false, id, restored, failed: f.path, error: `backup ${id}: restoring ${f.path} failed (${e.message}); already restored: ${restored.join(', ') || 'none'}` };
    }
    restored.push(f.path);
  }
  append(join(root, 'ledger', 'events.jsonl'), { type: 'evolve.revert', backup: id, files: restored, forced: changed.length > 0 });
  return { ok: true, id, restored, ...(changed.length ? { forced: changed } : {}) };
}
