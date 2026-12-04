import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, posix } from 'node:path';
import { loadEnv } from './env.mjs';
import { append } from './ledger.mjs';
import { evidenceConf, fill } from './evidence.mjs';
import { appendGreen, covered, e2eOfParts, runFolder, splitParts, treeOf } from './runRecord.mjs';
import { normPath, samePath } from './paths.mjs';
import { publishTopic } from './board.mjs';
import { notify as sendNotice } from './notify.mjs';
import { listProjects } from './project.mjs';
import { canRaiseToDone, syncSpecStatus, ticketsClosed } from './specStatus.mjs';
import { ledgerFiles, setTopicFields, topicFm, topicText } from './topic.mjs';

const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const events = (file) => read(file).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

function recentMerges(workspaces, repo, selfDir, since) {
  const found = new Map();
  const seen = [];
  for (const ws of workspaces) {
    if (seen.some((s) => samePath(s, ws))) continue;
    seen.push(ws);
    for (const file of ledgerFiles(ws)) {
      const dir = dirname(file);
      const name = basename(dir);
      if (samePath(dir, selfDir)) continue;
      for (const e of events(file)) {
        if (e?.type === 'spec.merged' && e.repo && samePath(e.repo, repo) && Date.parse(e.ts) >= since) found.set(name, name);
      }
    }
  }
  return [...found.keys()];
}

const gitBranch = (cwd) => {
  const r = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], { windowsHide: true, cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};

const gitBase = (cwd) => {
  const own = spawnSync('git', ['config', '--get', 'cx.baseBranch'], { windowsHide: true, cwd, encoding: 'utf8' });
  if (own.status === 0 && own.stdout.trim()) return own.stdout.trim();
  const def = spawnSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { windowsHide: true, cwd, encoding: 'utf8' });
  return def.status === 0 && def.stdout.trim() ? def.stdout.trim().replace(/^origin\//, '') : null;
};

const gitSync = (cwd, branchName) => {
  const git = (...args) => spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' });
  const fetched = git('fetch', '-q', 'origin', branchName);
  if (fetched.status !== 0) return { ok: false, detail: `git fetch origin ${branchName} failed: ${(fetched.stderr || '').trim()}` };
  const pulled = git('merge', '--ff-only', `origin/${branchName}`);
  if (pulled.status !== 0) return { ok: false, detail: `git merge --ff-only origin/${branchName} failed: ${(pulled.stderr || pulled.stdout || '').trim()}` };
  const head = git('rev-parse', 'HEAD');
  return { ok: true, head: head.status === 0 ? head.stdout.trim() : null };
};

const gitTreeAt = (cwd, commit, branchName) => {
  const at = () => spawnSync('git', ['rev-parse', '-q', '--verify', `${commit}^{tree}`], { windowsHide: true, cwd, encoding: 'utf8' });
  let r = at();
  if (r.status !== 0 && branchName) {
    spawnSync('git', ['fetch', '-q', 'origin', branchName], { windowsHide: true, cwd, encoding: 'utf8' });
    r = at();
  }
  return r.status === 0 ? r.stdout.trim() : null;
};

const gitContains = (cwd, commit, head) => spawnSync('git', ['merge-base', '--is-ancestor', commit, head], { windowsHide: true, cwd, encoding: 'utf8' }).status === 0;

function gateParts(repo, commands) {
  const folder = runFolder(repo);
  return folder ? splitParts(commands.join(' && '), folder.root, folder.start) : [];
}

function recordGreen(repo, tree, head, commands) {
  if (!tree || treeOf(repo) !== tree) return;
  const parts = gateParts(repo, commands);
  appendGreen(repo, { commit: head ?? null, tree, source: 'postmerge', parts, e2e: e2eOfParts(parts), golden: false });
}

const rerunRefusal = (detail) => ({ merged: true, gate: false, rerun: true, refused: true, detail });

function rerunBlocked(dir, evs, lastReopen) {
  const after = lastReopen >= 0 ? evs.slice(lastReopen + 1) : [];
  if (lastReopen < 0 || evs[lastReopen].by !== 'postmerge.gate' || after.some((e) => e.type === 'spec.merged' || e.type === 'spec.done')) {
    return 'the topic is not reopened by the gate after the merge: nothing to rerun';
  }
  if (!ticketsClosed(dir)) return 'a ticket of the topic is not closed: nothing to rerun';
  if (!canRaiseToDone(topicFm(dir).status)) return `the topic status '${topicFm(dir).status}' cannot be raised to done: nothing to rerun`;
  return null;
}

function rerunGate({ dir, repo, evs, run, notify, branch, base, sync, mergeCommit, contains }) {
  const spec = basename(dir);
  const ledger = join(dir, 'ledger.jsonl');
  const refuse = rerunRefusal;
  const conf = evidenceConf(topicText(dir)).conf ?? {};
  const commands = [conf.testFull, conf.e2e && fill(conf.e2e, 'specs', [])].filter(Boolean);
  if (!commands.length) return refuse('the plan has no gate command: nothing to rerun');
  const gitMerge = evs.findLast((e) => e.type === 'git.merge' && e.commit)?.commit;
  const commit = gitMerge ?? (mergeCommit ? mergeCommit() : null);
  if (!commit) return refuse('the merge commit of the pull request cannot be found: nothing to rerun');
  const head = branch(repo);
  const want = base(repo);
  if (want ? head !== want : head !== 'main' && head !== 'master') return refuse(`the checkout is not on the base branch (on ${head || 'no branch'}, base ${want ?? 'main'}): nothing to rerun`);
  const synced = sync(repo, head);
  if (!synced.ok) return refuse(`the checkout cannot be synced: ${synced.detail}`);
  if (!contains(repo, commit, synced.head ?? 'HEAD')) return refuse(`the head ${synced.head ?? 'HEAD'} does not hold the merge commit ${commit}: nothing to rerun`);
  const tree = treeOf(repo);
  const runs = commands.map((command) => ({ command, exit: run(command, repo) }));
  const failed = runs.filter((r) => r.exit !== 0);
  const result = failed.length ? 'fail' : 'pass';
  if (!failed.length) recordGreen(repo, tree, synced.head, commands);
  append(ledger, { type: 'postmerge.gate', spec, repo, rerun: true, result, runs, ...(synced.head ? { head: synced.head } : {}) });
  if (failed.length) {
    const what = failed.map((r) => `\`${r.command}\` (exit ${r.exit})`).join(', ');
    notify('watch.blocked', {
      title: `CX: post-merge gate rerun red (${spec})`,
      body: `${spec} rerun failed on ${synced.head ?? head}: ${what}. The topic stays reopened.`,
      workspace: dirname(dirname(dir)),
      spec: dir,
    });
    return { merged: true, gate: true, rerun: true, result, runs, reopened: true, spec_status: 'in-progress' };
  }
  const specStatus = syncSpecStatus(dir, { merged: true });
  return { merged: true, gate: true, rerun: true, result, runs, ...(specStatus ? { spec_status: specStatus } : {}) };
}

export function postmerge({
  dir, repo, run, notify, now = Date.now, workspaces = [], env = process.env, branch = gitBranch, base = gitBase, sync = gitSync,
  merged, pr = null, rerun = false, mergeCommit, contains = gitContains, treeAt = gitTreeAt,
}) {
  const spec = basename(dir);
  const ledger = join(dir, 'ledger.jsonl');
  const t = now();
  const evs = events(ledger);
  const lastReopen = evs.findLastIndex((e) => e.type === 'spec.reopened');
  if (rerun) {
    const blocked = rerunBlocked(dir, evs, lastReopen);
    if (blocked) return rerunRefusal(blocked);
  }
  if (merged) {
    const seen = merged();
    if (!seen?.verified) return { merged: false, gate: false, detail: seen?.detail ?? 'the pull request is not merged' };
  }
  const same = (e) => e.type === 'spec.merged' && (pr == null || e.pr == null || Number(e.pr) === Number(pr));
  if (rerun) return rerunGate({ dir, repo, evs, run, notify, branch, base, sync, mergeCommit, contains });
  const afterReopen = evs.slice(lastReopen + 1);
  if (lastReopen >= 0 && !afterReopen.some((e) => e.type === 'spec.merged' || e.type === 'spec.done') && evs.slice(0, lastReopen).some(same)) {
    return {
      merged: true,
      gate: false,
      reopened: true,
      detail: 'the topic was reopened after this merge (red gate); two ways on: the merge of its next pull request finishes it, '
        + 'or `cx-exec postmerge <dir> --repo <path> --rerun` when the cause of the red gate was outside the topic',
    };
  }
  const closedByRerun = afterReopen.some((e) => e.type === 'spec.done') && evs.slice(0, lastReopen).some(same);
  if (!closedByRerun && !afterReopen.some(same)) append(ledger, { type: 'spec.merged', spec, repo, ...(pr == null ? {} : { pr: Number(pr) }) });
  let specStatus = syncSpecStatus(dir, { merged: true });
  const done = (res) => ({ merged: true, ...(specStatus ? { spec_status: specStatus } : {}), ...res });
  const windowMin = Number(env.CX_MERGE_WINDOW_MIN) > 0 ? Number(env.CX_MERGE_WINDOW_MIN) : 60;
  const skip = (extra) => {
    append(ledger, { type: 'postmerge.skip', spec, repo, window_min: windowMin, ...extra });
    return done({ gate: false, ...extra });
  };
  const head = branch(repo);
  const want = base(repo);
  if (want ? head !== want : head !== 'main' && head !== 'master') return skip({ reason: 'not-base', branch: head, base: want ?? 'main' });
  const others = recentMerges(workspaces, repo, dir, t - windowMin * 60000);
  const runs0 = evs.slice(lastReopen + 1).filter((e) => e.type === 'evidence.run' && e.command);
  const gateE2e = [...new Set(runs0.filter((e) => e.gate === true && e2eOfParts(splitParts(String(e.command)))).map((e) => String(e.command)))];
  const commit = gateE2e.length ? evs.findLast((e) => e.type === 'git.merge' && (pr == null || Number(e.pr) === Number(pr)))?.commit ?? mergeCommit?.() ?? null : null;
  const mergedTree = commit ? treeAt(repo, commit, want ?? head) : null;
  const unproven = gateE2e.filter((c) => !(mergedTree && covered(repo, mergedTree, c)));
  const across = [...new Set([...runs0.filter((e) => e.across).map((e) => String(e.command)), ...unproven])];
  if (!others.length && !across.length) return skip({});
  const conf = evidenceConf(topicText(dir)).conf ?? {};
  const commands = [...new Set([conf.testFull, ...across, others.length && conf.e2e && fill(conf.e2e, 'specs', [])].filter(Boolean))];
  if (!commands.length) return skip({ reason: 'no-commands' });
  const synced = sync(repo, head);
  if (!synced.ok) return skip({ reason: 'checkout-not-synced', detail: synced.detail });
  const tree = treeOf(repo);
  const parts = tree ? gateParts(repo, commands) : [];
  const prior = tree ? covered(repo, tree, { parts, e2e: e2eOfParts(parts), golden: false }) : null;
  if (prior) return skip({ reason: 'tree-checked', tree, from_ts: prior.ts, from_source: prior.source, from_commit: prior.commit });
  const runs = commands.map((command) => ({ command, exit: run(command, repo) }));
  const failed = runs.filter((r) => r.exit !== 0);
  const result = failed.length ? 'fail' : 'pass';
  if (!failed.length) recordGreen(repo, tree, synced.head, commands);
  append(ledger, { type: 'postmerge.gate', spec, repo, other: others, result, runs, ...(synced.head ? { head: synced.head } : {}) });
  if (failed.length) {
    const what = failed.map((r) => `\`${r.command}\` (exit ${r.exit})`).join(', ');
    const from = topicFm(dir).status ?? null;
    setTopicFields(dir, { status: 'in-progress', reopened: `${new Date(t).toISOString().slice(0, 10)} gate after the merge red: ${what}` });
    append(ledger, { type: 'spec.reopened', spec, repo, from, by: 'postmerge.gate', failed: failed.map((r) => ({ command: r.command, exit: r.exit })) });
    specStatus = 'in-progress';
    notify('watch.blocked', {
      title: `CX: post-merge gate red (${spec})`,
      body: `${others.length ? `${spec} and ${others.join(', ')} merged within ${windowMin} min` : `${spec} merged; its gate e2e had no green run on the merged tree`}; `
        + `failed on ${head}: ${what}. The topic is reopened.`,
      workspace: dirname(dirname(dir)),
      spec: dir,
    });
    return done({ gate: true, result, other: others, runs, reopened: true });
  }
  return done({ gate: true, result, other: others, runs });
}

const ghRun = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

export function remindersFor(dir, pr, repo, { run = ghRun, env, home } = {}) {
  try {
    const raw = loadEnv({ workspace: dirname(dirname(dir)), home, env }).values.CX_POSTMERGE_REMIND ?? '';
    const entries = raw.split(';;').map((e) => e.trim()).filter(Boolean).flatMap((e) => {
      const at = e.indexOf('::');
      return at > 0 ? [{ pattern: e.slice(0, at).trim().replace(/\\/g, '/'), text: e.slice(at + 2).trim() }] : [];
    });
    if (!entries.length) return [];
    const r = run('gh', ['pr', 'view', String(pr), '--json', 'files'], repo);
    if (r.status !== 0) return [];
    const files = JSON.parse(r.stdout).files.map((f) => String(f.path).replace(/\\/g, '/'));
    const hit = ({ pattern }) => files.some((f) => (pattern.includes('*') ? posix.matchesGlob(f, pattern) : f.startsWith(pattern)));
    return entries.filter(hit).map((e) => e.text);
  } catch {
    return [];
  }
}

const POSTMERGE_TIMEOUT_MS = 30 * 60 * 1000;

const ghMergeCommit = (pr, repo) => () => {
  if (pr == null) return null;
  const r = ghRun('gh', ['pr', 'view', String(pr), '--json', 'mergeCommit'], repo);
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout).mergeCommit?.oid ?? null; } catch { return null; }
};

export function recordMerge(dir, repo, { merged, pr, rerun = false } = {}) {
  const workspaces = [dirname(dirname(dir)), ...listProjects().map((w) => w.path)].filter(Boolean).map(normPath);
  const run = (command, cwd) => {
    const r = spawnSync(command, { windowsHide: true, cwd, shell: true, stdio: ['ignore', 2, 2], timeout: POSTMERGE_TIMEOUT_MS });
    return r.status ?? 1;
  };
  const res = postmerge({ dir, repo, run, notify: sendNotice, workspaces, merged, pr, rerun, mergeCommit: ghMergeCommit(pr, repo) });
  if (res.merged && !res.refused) publishTopic(dir);
  return res;
}
