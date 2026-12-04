import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { topicFolders } from './project.mjs';
import { TOPICS_DIR, mirrorFiles, topicDirs, topicFm, topicsRoot } from './topic.mjs';

const CLOSED = ['done', 'abandoned'];
const LEGACY = 'specs';

const sameFile = (a, b) => {
  if (!existsSync(b)) return false;
  const x = statSync(a);
  const y = statSync(b);
  return x.size === y.size && Math.abs(x.mtimeMs - y.mtimeMs) < 2;
};

const parseFolders = (wsPath, v) => topicFolders(wsPath, v).paths;

export const isOpen = (fm) => !CLOSED.includes(fm.status) && !fm.archived;

function readSpecs(wsPath) {
  return topicDirs(wsPath).map((dir) => {
    const fm = topicFm(dir);
    return { id: basename(dir), dir, open: isOpen(fm), projects: parseFolders(wsPath, fm.folders) };
  });
}

function readme(wsPath) {
  return `# Topics (read-only copy)

This folder is a read-only copy of the open topics from the CX workspace:

    ${topicsRoot(wsPath)}

Do not edit files here. Edits are lost on the next refresh (\`cx-spec mirror\`).
`;
}

export const mirrorStats = { excludeCalls: 0 };
function excludeCx(project) {
  mirrorStats.excludeCalls++;
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { windowsHide: true, cwd: project, encoding: 'utf8' });
  if (r.status !== 0 || !r.stdout.trim()) return false;
  const file = join(resolve(project, r.stdout.trim()), 'info', 'exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim() === '.cx/')) return false;
  mkdirSync(join(file, '..'), { recursive: true });
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}.cx/\n`);
  return true;
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));
}

function pruneEmpty(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const sub = join(dir, e.name);
    pruneEmpty(sub);
    if (!readdirSync(sub).length) rmdirSync(sub);
  }
}

function syncTopic(src, dest, dryRun = false) {
  const files = mirrorFiles(src);
  const stale = listFiles(dest).filter((f) => !files.includes(f));
  let copied = 0;
  let unchanged = 0;
  for (const f of files) {
    const from = join(src, f);
    const to = join(dest, f);
    if (sameFile(from, to)) {
      unchanged++;
      continue;
    }
    copied++;
    if (dryRun) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    const t = statSync(from);
    utimesSync(to, t.atime, t.mtime);
  }
  if (!dryRun && stale.length) {
    for (const f of stale) rmSync(join(dest, f), { force: true });
    pruneEmpty(dest);
  }
  return { copied, unchanged, removed: stale.length };
}

function writeReadme(root, wsPath) {
  const rd = join(root, 'README.md');
  const text = readme(wsPath);
  if (!existsSync(rd) || readFileSync(rd, 'utf8') !== text) writeFileSync(rd, text);
}

export function mirrorSpec(dir) {
  try {
    const id = basename(resolve(dir));
    const fm = topicFm(dir);
    const wsPath = dirname(dirname(resolve(dir)));
    for (const project of parseFolders(wsPath, fm.folders)) {
      if (!existsSync(project)) continue;
      rmSync(join(project, '.cx', LEGACY), { recursive: true, force: true });
      const root = join(project, '.cx', TOPICS_DIR);
      const dest = join(root, id);
      if (!isOpen(fm)) {
        rmSync(dest, { recursive: true, force: true });
        continue;
      }
      const fresh = !existsSync(dest);
      mkdirSync(dest, { recursive: true });
      const { copied, removed } = syncTopic(dir, dest);
      if (fresh || copied || removed) excludeCx(project);
      writeReadme(root, wsPath);
    }
  } catch (e) {
    process.stderr.write(`warning: spec mirror failed: ${e.message}\n`);
  }
}

export function unmirrorSpec(dir) {
  for (const project of parseFolders(dirname(dirname(resolve(dir))), topicFm(dir).folders)) rmSync(join(project, '.cx', TOPICS_DIR, basename(resolve(dir))), { recursive: true, force: true });
}

export function mirror({ wsPath, project, dryRun = false }) {
  const specs = readSpecs(wsPath);
  const only = project ? resolve(project) : null;
  const key = (p) => resolve(p).toLowerCase();
  const byProject = new Map();
  for (const s of specs) {
    for (const p of s.projects) {
      if (only && key(p) !== key(only)) continue;
      if (!existsSync(p)) continue;
      if (!byProject.has(key(p))) byProject.set(key(p), { path: resolve(p), wanted: [] });
      if (s.open) byProject.get(key(p)).wanted.push(s);
    }
  }
  if (only && existsSync(only) && !byProject.has(key(only))) byProject.set(key(only), { path: only, wanted: [] });
  let copied = 0;
  let unchanged = 0;
  let removed = 0;
  for (const { path, wanted } of byProject.values()) {
    const rm = (p) => {
      removed += listFiles(p).length;
      if (!dryRun) rmSync(p, { recursive: true, force: true });
    };
    const legacy = join(path, '.cx', LEGACY);
    if (existsSync(legacy)) rm(legacy);
    const root = join(path, '.cx', TOPICS_DIR);
    if (!wanted.length && !existsSync(root)) continue;
    if (!dryRun) {
      mkdirSync(root, { recursive: true });
      excludeCx(path);
    }
    const ids = new Set(wanted.map((s) => s.id));
    if (existsSync(root)) {
      for (const e of readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory() && !ids.has(e.name)) rm(join(root, e.name));
      }
    }
    for (const s of wanted) {
      const n = syncTopic(s.dir, join(root, s.id), dryRun);
      copied += n.copied;
      unchanged += n.unchanged;
      removed += n.removed;
    }
    if (!dryRun) writeReadme(root, wsPath);
  }
  return { copied, unchanged, removed, projects: [...byProject.values()].map((p) => p.path) };
}
