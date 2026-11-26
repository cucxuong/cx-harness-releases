import { existsSync, lstatSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { folderPaths } from './project.mjs';
import { gh } from './pr.mjs';
import { removeOrphanWorktree, removeWorktree, unlockDeadClaude } from './worktreeRemove.mjs';

const BRANCH_GONE = /branch '[^']*' not found|no such branch/i;
const REMOTE_MS = 30000;
const REMOTE = { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, timeout: REMOTE_MS };
const GUARDED = new Set(['dev', 'main', 'master']);
const guarded = (ref) => GUARDED.has(String(ref).replace(/^refs\/heads\//, '').toLowerCase());
const GUARD_WHY = (b) => `${b} is a protected branch (dev, main, master) and is never deleted`;

function git(cwd, args, extra = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, ...extra });
  if (r.status === 0) return { ok: true, out: (r.stdout ?? '').trim(), error: null };
  const late = r.error?.code === 'ETIMEDOUT';
  return { ok: false, out: '', error: late ? `git timed out after ${REMOTE_MS / 1000} s` : (r.stderr || r.error?.message || 'git failed').trim() };
}

function lstatOk(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

const unq = (v) => (v ? String(v).replace(/^["']|["']$/g, '') : '');

export function mergedPr(events) {
  const num = (e) => String(e?.pr ?? '').replace(/^#/, '');
  const hit = events.filter((e) => (e?.type === 'spec.merged' || e?.type === 'git.merge') && /^\d+$/.test(num(e))).at(-1);
  return hit ? num(hit) : null;
}

function removeTopicWorktree(wt, known, id) {
  const common = lstatOk(join(wt, '.git')) ? git(wt, ['rev-parse', '--git-common-dir']) : null;
  const main = common?.ok ? resolve(wt, common.out, '..') : null;
  const lock = main ? unlockDeadClaude(wt, main) : { unlocked: false, kept: null };
  if (lock.error) return { main, head: null, out: { worktree_removed: false, worktree_error: lock.error } };
  if (lock.kept) return { main, head: null, out: { worktree_removed: false, worktree_kept: lock.kept, worktree_error: lock.kept } };
  const head = main ? git(wt, ['symbolic-ref', '--short', '-q', 'HEAD']) : null;
  const r = main ? removeWorktree(wt, main) : removeOrphanWorktree(wt, known, id);
  if (!r.removed && lock.unlocked) git(main, ['worktree', 'lock', '--reason', lock.reason, wt]);
  const out = { worktree_removed: r.removed };
  if (!r.removed) out.worktree_error = r.error;
  if (r.dirty) out.worktree_kept = `kept: ${r.error}`;
  if (r.left.length) out.worktree_left = r.left;
  if (r.held?.length) out.worktree_held = r.held;
  if (r.processes?.length) out.worktree_processes = r.processes;
  return { main, head: r.removed && head?.ok ? head.out : null, out };
}

function byMerge(branch, repos) {
  const out = { branch_removed: false };
  let last = null;
  let gone = false;
  if (guarded(branch)) return { branch_removed: false, branch_kept: [`${branch}: ${GUARD_WHY(branch)}`], branch_error: GUARD_WHY(branch) };
  for (const repo of repos) {
    const r = git(repo, ['branch', '-d', branch]);
    if (r.ok) return { branch_removed: true };
    if (BRANCH_GONE.test(r.error)) gone = true;
    else last = r.error;
  }
  if (gone && !last) out.branch_removed = true;
  if (last) out.branch_error = last;
  else if (!out.branch_removed) out.branch_error = 'no repo found to delete the branch from';
  return out;
}

function prView(pr, repo) {
  const r = gh(['pr', 'view', pr, '--json', 'state,headRefOid,headRefName,baseRefName'], repo, REMOTE_MS);
  if (!r.ok) return { why: `gh pr view ${pr} failed: ${r.err || 'no output'}` };
  try {
    const j = JSON.parse(r.out);
    if (j?.state !== 'MERGED') return { why: `pull request #${pr} is ${j?.state || 'in no known state'}, not MERGED` };
    return { oid: j.headRefOid, head: j.headRefName, base: j.baseRefName };
  } catch {
    return { why: `gh pr view ${pr} gave no JSON` };
  }
}

function originTip(repo, ref) {
  const ls = git(repo, ['ls-remote', 'origin', ref], REMOTE);
  if (!ls.ok) return { why: `ls-remote failed: ${ls.error}` };
  const line = ls.out.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((p) => p[1] === ref);
  return { tip: line ? line[0] : null };
}

function pushDelete(repo, ref, tip) {
  if (guarded(ref)) return GUARD_WHY(ref.replace(/^refs\/heads\//, ''));
  const push = git(repo, ['push', `--force-with-lease=${ref}:${tip}`, 'origin', `:${ref}`], REMOTE);
  return push.ok ? true : `push failed: ${push.error}`;
}

function remoteDelete(repo, ref, tip) {
  if (!git(repo, ['remote', 'get-url', 'origin']).ok) return null;
  const o = originTip(repo, ref);
  if (o.why || !o.tip) return o.why ?? null;
  return o.tip === tip ? pushDelete(repo, ref, tip) : `origin has another commit ${o.tip}`;
}

function checkedOut(repo, ref) {
  const r = git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return `git worktree list failed: ${r.error}`;
  const block = r.out.split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/)).find((l) => l.includes(`branch ${ref}`));
  return block ? `checked out in ${block[0].slice(9)}` : null;
}

function byPr(branches, repos, pr) {
  const out = { branch_removed: true, branch_deleted: [], branch_remote_deleted: [] };
  const kept = [];
  let view = null;
  const merged = (repo, b, tip) => {
    view ??= prView(pr, repo);
    if (view.why) return view.why;
    if (b !== view.head) return `${b} is not the head branch ${view.head || 'unknown'} of pull request #${pr}`;
    if (b === view.base) return `${b} is the base branch of pull request #${pr}`;
    return view.oid === tip ? null : `pull request #${pr} head ${view.oid || 'unknown'} is not the branch tip ${tip}`;
  };
  const onOrigin = (b, ref) => {
    const repo = repos.find((p) => git(p, ['remote', 'get-url', 'origin']).ok);
    const o = repo ? originTip(repo, ref) : { tip: null };
    if (!o.why && !o.tip) return;
    const res = o.why ?? merged(repo, b, o.tip) ?? pushDelete(repo, ref, o.tip);
    if (res === true) out.branch_remote_deleted.push(b);
    else kept.push(`${b} on origin: ${res}`);
  };
  for (const b of branches) {
    const ref = `refs/heads/${b}`;
    const repo = repos.find((p) => git(p, ['rev-parse', '--verify', '-q', ref]).ok);
    if (!repo) {
      onOrigin(b, ref);
      continue;
    }
    const tip = git(repo, ['rev-parse', '--verify', '-q', ref]).out;
    const why = (guarded(ref) ? GUARD_WHY(b) : null) ?? checkedOut(repo, ref) ?? merged(repo, b, tip);
    const del = why || guarded(ref) ? null : git(repo, ['update-ref', '-d', ref, tip]);
    if (!del?.ok) {
      out.branch_removed = false;
      kept.push(`${b}: ${why ?? del.error}`);
      continue;
    }
    git(repo, ['config', '--remove-section', `branch.${b}`]);
    out.branch_deleted.push(b);
    const remote = remoteDelete(repo, ref, tip);
    if (remote === true) out.branch_remote_deleted.push(b);
    else if (remote) kept.push(`${b} on origin: ${remote}`);
  }
  if (kept.length) Object.assign(out, { branch_kept: kept, branch_error: kept.join('; ') });
  return out;
}

export function cleanupMerged(dir, fm, events) {
  const wt = unq(fm.worktree) && resolve(unq(fm.worktree));
  const branch = unq(fm.branch);
  const known = [];
  for (const k of ['repo', 'code_repo', 'code-repo']) if (unq(fm[k])) known.push(resolve(unq(fm[k])));
  known.push(...folderPaths(resolve(dir, '..', '..')));
  const res = {};
  const repos = [];
  let head = null;
  if (wt && existsSync(wt)) {
    const w = removeTopicWorktree(wt, [...new Set(known)], fm.id || basename(dir));
    Object.assign(res, w.out);
    if (w.main) repos.push(w.main);
    head = w.head;
  }
  if (!branch) return res;
  repos.push(...known);
  const list = [...new Set(repos)].filter((p) => existsSync(p));
  const pr = mergedPr(events);
  return Object.assign(res, pr ? byPr([...new Set([branch, head].filter(Boolean))], list, pr) : byMerge(branch, list));
}
