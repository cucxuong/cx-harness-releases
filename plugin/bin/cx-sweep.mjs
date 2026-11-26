import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { frontmatter } from '../lib/specdoc.mjs';
import { tiersFor } from '../lib/knowledge.mjs';
import { planDerot } from '../lib/kb-derot.mjs';
import { projectPath, resolveProject } from '../lib/project.mjs';
import { normPath, samePath } from '../lib/paths.mjs';
import { LEDGER_FILE, readTickets, topicDirs, topicFm } from '../lib/topic.mjs';

const USAGE = 'usage: cx-sweep scan [--cwd <dir>] [--project <name>]';
const DAY = 86400000;
const LONG_LINE = 150;
const MAX_TODOS = 50;
const DOCS = new Set(['README.md', 'GLOSSARY.md', 'CLAUDE.md', 'AGENTS.md']);
const FINISHED = new Set(['done', 'abandoned']);
const SKIP_TODO_PATH = /(^|\/)(node_modules|_?fixtures?)\//;

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });

function gitOut(cwd, args) {
  const r = git(cwd, args);
  if (r.error) throw new Error(`git missing: ${r.error.message}`);
  if (r.status !== 0) throw new Error(String(r.stderr || '').trim().split('\n')[0] || `git ${args[0]} failed`);
  return r.stdout;
}

const topLevel = (cwd) => gitOut(cwd, ['rev-parse', '--show-toplevel']).trim();

const readJsonl = (file) => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
  } catch {
    return [];
  }
};


function memoryList(cwd) {
  const dir = join(homedir(), '.claude', 'projects', resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  const memory = { dir, files: [], index: [] };
  if (!existsSync(dir)) return memory;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').sort()) {
    const text = readFileSync(join(dir, f), 'utf8');
    const fm = frontmatter(text) || {};
    memory.files.push({ file: f, name: fm.name ?? '', description: fm.description ?? '', chars: text.length, modified: statSync(join(dir, f)).mtime.toISOString() });
  }
  const index = join(dir, 'MEMORY.md');
  if (existsSync(index)) {
    memory.index = readFileSync(index, 'utf8').split(/\r?\n/).filter((l) => l.trim())
      .map((line) => ({ line, chars: line.length, long: line.length > LONG_LINE }));
  }
  return memory;
}

const knowledgeList = (cwd) =>
  planDerot({ tiers: tiersFor({ cwd }), now: Date.now(), projectRoot: cwd }).map(({ ref, action, reason }) => ({ ref, action, reason }));

function docsList(cwd) {
  const top = topLevel(cwd);
  return gitOut(top, ['ls-files']).split('\n').filter((p) => p && DOCS.has(basename(p)) && existsSync(join(top, p))).map((path) => ({
    path,
    lines: readFileSync(join(top, path), 'utf8').split(/\r?\n/).filter((l, i, all) => i < all.length - 1 || l !== '').length,
    last_commit: gitOut(top, ['log', '-1', '--format=%cs', '--', path]).trim(),
  }));
}

function statusSince(events, id, status) {
  let since = null;
  for (const e of events) {
    if (e.type !== 'task.status' || e.task !== id) continue;
    if (String(e.status ?? '').trim() === status) since ??= e.ts;
    else since = null;
  }
  return since;
}

function blockedList(proj) {
  const out = [];
  for (const dir of topicDirs(proj)) {
    if (FINISHED.has(topicFm(dir).status)) continue;
    const events = readJsonl(join(dir, LEDGER_FILE));
    for (const t of readTickets(dir)) {
      const status = String(t.status).trim();
      const kind = /^(blocked|deferred)(?![A-Za-z0-9_-])/i.exec(status);
      if (!kind) continue;
      const since = statusSince(events, t.id, status);
      const from = since ? Date.parse(since) : statSync(join(dir, t.file)).mtimeMs;
      out.push({
        topic: basename(dir),
        ticket: t.id,
        reason: status.slice(kind[0].length).replace(/^\s*:?\s*/, ''),
        days: Math.max(0, Math.floor((Date.now() - from) / DAY)),
        approx: !since,
      });
    }
  }
  return out;
}

function unarchivedList(proj) {
  return topicDirs(proj).flatMap((dir) => {
    const fm = topicFm(dir);
    if (!FINISHED.has(fm.status) || fm.archived) return [];
    const last = readJsonl(join(dir, LEDGER_FILE)).map((e) => e.ts).filter(Boolean).pop() ?? null;
    return [{ topic: basename(dir), status: fm.status, last_event: last }];
  });
}

function worktreeList(cwd, proj) {
  const finished = new Map();
  for (const dir of topicDirs(proj)) {
    const fm = topicFm(dir);
    if (FINISHED.has(fm.status)) finished.set(fm.id || basename(dir), { dir, fm });
  }
  const out = [];
  let path = null;
  for (const l of [...gitOut(cwd, ['worktree', 'list', '--porcelain']).split(/\r?\n/), '']) {
    if (l.startsWith('worktree ')) path = l.slice(9);
    const m = /^branch refs\/heads\/((?:cx|spike)\/(.+))$/.exec(l);
    const t = m && finished.get(m[2]);
    if (!t) continue;
    out.push({
      path: normPath(path),
      branch: m[1],
      topic: m[2],
      merged: readJsonl(join(t.dir, LEDGER_FILE)).some((e) => e.type === 'spec.merged'),
      cleanable: Boolean(t.fm.worktree) && samePath(t.fm.worktree, path),
    });
  }
  return out;
}

function todoList(cwd) {
  const top = topLevel(cwd);
  const r = git(top, ['grep', '-n', '-I', '-E', 'TODO|FIXME']);
  if (r.status > 1) throw new Error(String(r.stderr || '').trim().split('\n')[0] || 'git grep failed');
  const hits = String(r.stdout || '').split('\n').flatMap((l) => {
    const m = /^(.+?):(\d+):(.*)$/.exec(l);
    return m && !SKIP_TODO_PATH.test(m[1]) ? [{ path: m[1], line: Number(m[2]), text: m[3].trim() }] : [];
  });
  return { count: hits.length, lines: hits.slice(0, MAX_TODOS) };
}


function scan(flags) {
  const cwd = normPath(flags.cwd ?? process.cwd());
  const skipped = [];
  const guard = (list, fn, empty) => {
    try {
      return fn();
    } catch (e) {
      skipped.push({ list, reason: e?.message || String(e) });
      return empty;
    }
  };
  const proj = flags.project ? projectPath(flags.project) : resolveProject({ cwd })?.path ?? null;
  const needProject = (fn) => () => {
    if (!proj) throw new Error(flags.project ? `project not found: ${flags.project}` : 'no project found');
    return fn(proj);
  };
  const needGit = (fn) => () => {
    if (!existsSync(cwd)) throw new Error(`no such folder: ${cwd}`);
    return fn();
  };
  return {
    ok: true,
    memory: guard('memory', () => memoryList(cwd), { dir: null, files: [], index: [] }),
    knowledge: guard('knowledge', needGit(() => knowledgeList(cwd)), []),
    docs: guard('docs', needGit(() => docsList(cwd)), []),
    blocked: guard('blocked', needProject(blockedList), []),
    unarchived: guard('unarchived', needProject(unarchivedList), []),
    worktrees: guard('worktrees', needProject((p) => worktreeList(cwd, p)), []),
    todos: guard('todos', needGit(() => todoList(cwd)), { count: 0, lines: [] }),
    skipped,
  };
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd !== 'scan') {
  process.stderr.write(`cx-sweep: ${cmd ? `unknown command: ${cmd}\n` : ''}${USAGE}\n`);
  process.exit(1);
}
const flags = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
process.stdout.write(JSON.stringify(scan(flags)) + '\n');
