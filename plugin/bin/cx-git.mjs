import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isTopicDir, readApprovals, readTicket, readTickets, sectionLines, setTopicFields, topicFile, topicFm, topicText } from '../lib/topic.mjs';
import { NOT_WAITED, awayState, byUserRefused, notifyWaiting, unattended } from '../lib/away.mjs';
import { append } from '../lib/ledger.mjs';
import { publishTopic } from '../lib/board.mjs';
import { dod, personSteps, waivedFindings } from '../lib/dod.mjs';
import { topicWork } from '../lib/work.mjs';
import { cxHome, normPath } from '../lib/paths.mjs';
import { readSession } from '../lib/project.mjs';
import { recordMerge } from '../lib/postmerge.mjs';
import { checkState, gh } from '../lib/pr.mjs';
import { NEXT, finishRefusedNext, mergeRefusedNext } from '../lib/next.mjs';
import { isDone, lockCheck, lockedFiles, needsTester } from '../lib/tester.mjs';

const LIST_FLAGS = ['files'];
const BOOL_FLAGS = ['no-worktree', 'keep-branch', 'no-push'];

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      pos.push(argv[i]);
      continue;
    }
    const k = argv[i].slice(2);
    if (BOOL_FLAGS.includes(k)) flags[k] = true;
    else if (LIST_FLAGS.includes(k)) {
      flags[k] ??= [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[k].push(argv[++i]);
    } else {
      const v = argv[++i];
      if (k in flags && flags[k] !== v) fail(`--${k} given twice with different values (${flags[k]}, ${v})`);
      flags[k] = v;
    }
  }
  return { pos, flags };
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
function fail(msg) {
  process.stderr.write(`cx-git: ${msg}\n`);
  process.exit(1);
}

function git(cwd, args, input) {
  const r = spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8', input });
  if (r.error) fail(`git: ${r.error.message}`);
  if (r.status !== 0) fail(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}
const gitOk = (cwd, args) => spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' }).status === 0;

function readSpec(specDir) {
  if (!isTopicDir(specDir)) fail(`missing ${topicFile(specDir)}`);
  const fm = topicFm(specDir);
  return { text: topicText(specDir), fm, id: fm.id || basename(specDir) };
}

function repoOf(flags) {
  if (!flags.repo) fail('--repo required');
  if (!existsSync(flags.repo)) fail(`repo not found: ${flags.repo}`);
  return normPath(flags.repo);
}

function keptBranch(repo) {
  const r = spawnSync('git', ['symbolic-ref', '-q', '--short', 'HEAD'], { windowsHide: true, cwd: repo, encoding: 'utf8' });
  const name = r.status === 0 ? r.stdout.trim() : '';
  if (!name) fail('start --keep-branch: HEAD is detached, there is no current branch to keep');
  const base = defaultBranch(repo);
  if (name === base) fail(`start --keep-branch: the current branch is ${base}, the base branch of this repo; check out a work branch first`);
  return name;
}

function start(specDir, flags) {
  const repo = repoOf(flags);
  const spec = readSpec(specDir);
  const spike = spec.fm.level === 'spike';
  if (flags['keep-branch'] && !flags['no-worktree']) fail('start: --keep-branch needs --no-worktree');
  const current = flags['keep-branch'] ? keptBranch(repo) : null;
  const branch = current ?? `${spike ? 'spike' : 'cx'}/${spec.id}`;
  let worktree = '';
  const exists = gitOk(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
  if (flags['no-worktree']) {
    if (!current) git(repo, exists ? ['checkout', branch] : ['checkout', '-b', branch]);
  } else {
    worktree = normPath(join(repo, '..', '.cx-wt', basename(repo), spec.id));
    if (!existsSync(worktree)) {
      git(repo, exists ? ['worktree', 'add', worktree, branch] : ['worktree', 'add', '-b', branch, worktree]);
    }
  }
  if (!/^---\r?\n/.test(spec.text)) fail(`${basename(topicFile(specDir))} has no frontmatter`);
  setTopicFields(specDir, { branch, worktree });
  publishTopic(specDir);
  if (spike) append(join(specDir, 'ledger.jsonl'), { type: 'spike.start', spec: spec.id, branch, worktree: worktree || null });
  out({ ok: true, branch, worktree: worktree || null });
}

function taskTitle(specDir, taskId) {
  const t = readTicket(specDir, taskId);
  return t ? t.title : fail(`task ${taskId} not found in ${basename(specDir)}`);
}

function workDir(spec, repo) {
  const w = spec.fm.worktree;
  return w && existsSync(w) ? normPath(w) : repo;
}

function trailers() {
  const t = process.env.CX_COMMIT_TRAILERS;
  return t ? t.replace(/\\n/g, '\n').trim() : '';
}

function runningFiles(specDir, taskId) {
  const res = new Set();
  for (const t of readTickets(specDir)) {
    if (String(t.status).split(/\s/)[0] !== 'running' || t.id === taskId) continue;
    const m = /^\s*-\s*files:\s*(.*)$/im.exec(t.plan);
    if (!m) continue;
    for (const p of m[1].split(',')) {
      const x = p.trim().replace(/^`|`$/g, '').trim();
      if (x) res.add(x.replace(/\\/g, '/'));
    }
  }
  return res;
}

function checkStrays(cwd, specDir, taskId, files) {
  const mine = new Set(files.map((f) => f.replace(/\\/g, '/')));
  const others = runningFiles(specDir, taskId);
  const r = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'], { windowsHide: true, cwd, encoding: 'utf8' });
  if (r.error || r.status !== 0) fail(`git status failed: ${r.error ? r.error.message : (r.stderr || r.stdout).trim()}`);
  const covers = (set, p) => {
    for (const e of set) {
      if (e === p) return true;
      const dir = e.endsWith('/') ? e : existsSync(join(cwd, e)) && statSync(join(cwd, e)).isDirectory() ? e + '/' : null;
      if (dir && p.startsWith(dir)) return true;
    }
    return false;
  };
  const stray = r.stdout
    .split('\0')
    .filter((e) => e.length > 3)
    .map((e) => e.slice(3))
    .filter((p) => !covers(mine, p) && !covers(others, p));
  if (stray.length) fail(`uncommitted paths not in FILES of ${taskId} nor of another running task: ${stray.join(', ')}`);
}

function commit(specDir, flags, pos) {
  const repo = repoOf(flags);
  const taskId = pos[1];
  if (!taskId) fail('missing <task-id>');
  const spec = readSpec(specDir);
  const cwd = workDir(spec, repo);
  const title = taskTitle(specDir, taskId);
  const files = flags.files && flags.files.length ? [...flags.files] : null;
  const ticket = readTicket(specDir, taskId);
  const locked = needsTester(specDir, ticket) && !isDone(ticket.status) ? lockedFiles(specDir, taskId) : [];
  if (locked.length) {
    const broken = lockCheck(cwd, locked);
    if (broken.length) {
      fail(`commit refused, locked test files of ${taskId} are not as the tester left them: ${broken.map((b) => `${b.path} (${b.why})`).join(', ')}. `
        + `Restore them; if a test is wrong, report STATUS: blocked with TEST-DISPUTE: <path> <why>, `
        + `and the tester changes it with cx-exec tests <spec-dir> ${taskId} --report <file> --amend "<reason>"`);
    }
    if (files) for (const f of locked) if (!files.some((x) => x.replace(/\\/g, '/') === f.path)) files.push(f.path);
  }
  if (files) {
    checkStrays(cwd, specDir, taskId, files);
    const staged = new Set(git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D']).split(/\r?\n/).filter(Boolean));
    const known = (f) => existsSync(join(cwd, f)) || gitOk(cwd, ['ls-files', '--error-unmatch', '--', f]);
    const toAdd = files.filter((f) => !staged.has(f.replace(/\\/g, '/')));
    const missing = toAdd.filter((f) => !known(f) && !gitOk(cwd, ['cat-file', '-e', `HEAD:${f.replace(/\\/g, '/')}`]));
    if (missing.length) fail(`not found in worktree, index or HEAD: ${missing.join(', ')}`);
    if (toAdd.length) git(cwd, ['add', '-A', '--', ...toAdd]);
  } else git(cwd, ['add', '-A']);
  const only = files ? ['--', ...files] : [];
  const paths = git(cwd, ['diff', '--cached', '--name-only', ...only]).split(/\r?\n/).filter(Boolean);
  if (!paths.length) fail('nothing to commit');
  const byWork = { bugfix: 'fix', refactor: 'refactor', optimize: 'perf', upgrade: 'chore' };
  const type = flags.type || (paths.every((p) => p.endsWith('.md')) ? 'docs' : byWork[topicWork(spec.fm)?.id] || 'feat');
  const msg = `${type}(${flags.scope || 'cx'}): ${title} [${taskId}]`;
  const tr = trailers();
  const message = tr ? `${msg}\n\n${tr}\n` : `${msg}\n`;
  git(cwd, ['commit', '-q', '-F', '-', ...only], message);
  out({ ok: true, sha: git(cwd, ['rev-parse', '--short', 'HEAD']), message: msg });
}

function defaultBranch(repo) {
  const own = spawnSync('git', ['config', '--get', 'cx.baseBranch'], { windowsHide: true, cwd: repo, encoding: 'utf8' });
  if (own.status === 0 && own.stdout.trim()) return own.stdout.trim();
  const r = spawnSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { windowsHide: true, cwd: repo, encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().replace(/^origin\//, '');
  for (const b of ['main', 'master']) {
    if (gitOk(repo, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`])) return b;
  }
  return 'main';
}

function planBody(specDir, spec) {
  const rows = readTickets(specDir).map((t) => `- ${t.id} ${t.title} (${t.status || 'pending'})`);
  const evDir = join(specDir, 'evidence');
  const ev = existsSync(evDir) ? readdirSync(evDir).sort() : [];
  return [
    `Spec: ${spec.id}`,
    '',
    '## Tasks',
    ...rows,
    '',
    '## Evidence',
    ...(ev.length ? ev.map((f) => `- evidence/${f}`) : ['- none']),
    '',
  ].join('\n');
}

function runGh(args, cwd) {
  const r = gh(args, cwd);
  if (!r.ok) fail(r.err === 'gh not found on PATH' ? r.err : `gh failed: ${r.err}`);
  return r.out;
}

const FINISH_POINTS = ['topic.converged', 'topic.record', 'topic.gate', 'topic.kind'];

function dodBody(specDir, override) {
  const lines = [];
  if (override) lines.push('## Definition of done: overridden', `Reason: ${override.reason}`, ...override.points.map((p) => `- ${p.id}: ${p.note}`), '');
  const waived = waivedFindings(specDir);
  if (waived.length) lines.push('## Waived findings', ...waived.map((w) => `- ${w.ticket}: ${w.line}`), '');
  const steps = personSteps(specDir);
  const said = (r) => (!r ? 'open' : `${NOT_WAITED[r.by] ?? 'allowed by the person'}, ${String(r.at).slice(0, 10)}${r.note ? `: ${r.note}` : ''}`);
  const approvals = readApprovals(topicFm(specDir));
  const unwaited = ['spec', 'plan'].map((what) => approvals.findLast((a) => a.what === what)).filter((a) => a && NOT_WAITED[a.by]);
  if (steps.length || unwaited.length) {
    lines.push('## Steps of the person', ...unwaited.map((a) => `- approval of the ${a.what}: ${said(a)}`), ...steps.map((s) => `- ${s.id} (${s.title}): ${said(s.record)}`), '');
  }
  return lines.length ? `\n${lines.join('\n')}` : '';
}

const TEXT_FILE = /(^|\/)(skills\/[^/]+\/SKILL\.md|agents\/[^/]+\.md)$/;
const hasText = (file) => { try { return readFileSync(file, 'utf8').trim() !== ''; } catch { return false; } };

function changedTextFiles(repo, cwd) {
  if (!existsSync(join(cwd, 'plugin', 'evals'))) return { files: [], base: null };
  const base = defaultBranch(repo);
  for (const ref of [`origin/${base}`, base]) {
    const r = spawnSync('git', ['diff', '--name-only', `${ref}...HEAD`], { windowsHide: true, cwd, encoding: 'utf8' });
    if (r.status === 0) return { files: r.stdout.split(/\r?\n/).map((f) => f.trim()).filter((f) => TEXT_FILE.test(f)), base: null };
  }
  return { files: [], base };
}

function finish(specDir, flags) {
  const repo = repoOf(flags);
  const spec = readSpec(specDir);
  const branch = spec.fm.branch || `cx/${spec.id}`;
  const cwd = workDir(spec, repo);
  const missing = dod(specDir, { repo: cwd }).topic.filter((p) => FINISH_POINTS.includes(p.id) && p.state === 'fail').map((p) => ({ id: p.id, note: p.note }));
  const reason = 'force' in flags ? String(flags.force ?? '').trim() : null;
  if (reason !== null && (!reason || reason.startsWith('--'))) fail('finish: --force needs a reason: --force "<why the pull request opens without these points>"');
  if (missing.length && reason === null) {
    out({ ok: false, missing: missing.map((p) => p.id), next: finishRefusedNext(missing.map((p) => p.id)) });
    fail(`finish refused, the definition of done of the topic does not hold (${missing.map((p) => `${p.id}: ${p.note}`).join('; ')}). `
      + `Fix it, or go on with --force "<reason>": the reason is recorded in the ledger and printed in the pull request`);
  }
  const { files: textFiles, base: lostBase } = changedTextFiles(repo, cwd);
  if (lostBase) {
    out({ ok: false, missing: ['finish.eval'] });
    fail(`finish refused, the base branch ${lostBase} could not be resolved (neither origin/${lostBase} nor ${lostBase}), `
      + `so it is unknown whether skill or agent text changed and plugin/evals needs evidence/eval.md for that. `
      + `Fix the base branch (git config cx.baseBranch)`);
  }
  if (textFiles.length &&!hasText(join(specDir, 'evidence', 'eval.md'))) {
    out({ ok: false, missing: ['finish.eval'] });
    fail(`finish refused, skill or agent text changed (${textFiles.join(', ')}) and the topic has no non-empty evidence/eval.md. `
      + `Run the eval cases (plugin/evals) on the old text and on the new text, and write both results into evidence/eval.md of the topic`);
  }
  const override = missing.length ? { reason, points: missing } : null;
  if (flags['no-push']) {
    const head = git(cwd, ['rev-parse', '--short', 'HEAD']);
    if (override) append(join(specDir, 'ledger.jsonl'), { type: 'dod.override', spec: spec.id, at: 'finish', reason: override.reason, points: override.points });
    append(join(specDir, 'ledger.jsonl'), { type: 'git.finish.local', spec: spec.id, branch, head });
    return out({ ok: true, pushed: false, branch, head, next: NEXT.finishLocal });
  }
  git(cwd, ['push', '-u', 'origin', branch]);
  if (override) append(join(specDir, 'ledger.jsonl'), { type: 'dod.override', spec: spec.id, at: 'finish', reason: override.reason, points: override.points });
  const tmp = mkdtempSync(join(tmpdir(), 'cx-pr-'));
  const bodyFile = join(tmp, 'body.md');
  const tr = trailers();
  writeFileSync(bodyFile, planBody(specDir, spec) + dodBody(specDir, override) + (tr ? `\n${tr}\n` : ''));
  try {
    const res = runGh(
      ['pr', 'create', '--base', defaultBranch(repo), '--head', branch, '--title', spec.fm.title || spec.id, '--body-file', bodyFile],
      cwd,
    );
    const pr_url = res.split(/\r?\n/).filter(Boolean).pop() || '';
    try {
      append(join(specDir, 'ledger.jsonl'), { type: 'git.finish', spec: spec.id, pr_url });
    } catch (err) {
      process.stderr.write(`warning: ledger append failed: ${err.message}\n`);
    }
    out({ ok: true, pr_url, next: NEXT.finishOpened });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}


const MERGE_POINTS = ['topic.tickets', 'topic.gate', 'topic.acceptance', 'topic.converged', 'topic.record', 'topic.kind', 'topic.human'];
const readLedger = (file) => { try { return readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const short = (sha) => String(sha ?? '').slice(0, 8) || 'unknown';
const gitTry = (cwd, args) => { const r = spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };

function prView(pr, cwd) {
  const raw = runGh(['pr', 'view', String(pr), '--json', 'state,url,headRefOid,headRefName,baseRefName,mergeable,statusCheckRollup,mergeCommit'], cwd);
  try { return JSON.parse(raw); } catch { return fail(`gh pr view ${pr} returned unparseable output`); }
}

function neverByMode(specDir, spec, cwd, repo, view) {
  const why = [];
  const own = gitTry(repo, ['config', '--get', 'cx.baseBranch']);
  const def = (gitTry(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) ?? '').replace(/^origin\//, '');
  if (own && def && own !== def && view.baseRefName === def) why.push(`the pull request goes into ${def}, the release branch of this repo (work branch: ${own})`);
  if (sectionLines(spec.text, 'Conventions').some((l) => /^\s*-\s*merge:\s*`?user`?\s*$/i.test(l))) why.push('the Conventions of the topic say `merge: user`');
  if (topicWork(spec.fm)?.userOnly) why.push(`the kind of work of the topic is ${spec.fm.work}`);
  const diff = gitTry(cwd, ['diff', '--name-only', `origin/${view.baseRefName}...HEAD`]);
  if (diff === null) why.push(`the diff against origin/${view.baseRefName} could not be read, so changed golden shots are unknown`);
  else {
    const golden = diff.split(/\r?\n/).filter((f) => /(^|\/)golden\/.+\.png$/i.test(f));
    const reviewFile = join(specDir, 'evidence', 'golden-review.md');
    const review = existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : '';
    const unnamed = golden.filter((f) => !review.includes(f));
    if (unnamed.length) why.push(`changed golden shots with no line in evidence/golden-review.md: ${unnamed.join(', ')}`);
    const open = review.split(/\r?\n/).filter((l) => /\b(Blocker|High)\b/.test(l) && !/\[(resolved|waived:\s*\S[^\]]*)\]\s*$/i.test(l));
    if (golden.length && open.length) why.push(`${open.length} Blocker or High line${open.length === 1 ? '' : 's'} open in evidence/golden-review.md`);
  }
  return why;
}

const LOCK_STALE_MS = 30 * 60 * 1000;
function mergeLock(repo, topic, onHeld) {
  const dir = join(cxHome(), 'state', 'merge');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash('sha1').update(normPath(repo).toLowerCase()).digest('hex').slice(0, 16)}.lock`);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ topic, pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' });
      process.on('exit', () => { try { rmSync(file, { force: true }); } catch { } });
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let held = null;
      try { held = JSON.parse(readFileSync(file, 'utf8')); } catch { }
      const fresh = held && Number.isInteger(held.pid) && alive(held.pid) && Date.now() - Date.parse(held.at) <= LOCK_STALE_MS;
      if (fresh) return onHeld(held);
      rmSync(file, { force: true });
    }
  }
  fail('merge: the merge lock of this repo could not be taken');
}

function merge(specDir, flags) {
  const repo = repoOf(flags);
  const spec = readSpec(specDir);
  const cwd = workDir(spec, repo);
  const ledger = join(specDir, 'ledger.jsonl');
  if ('by' in flags && flags.by !== 'user') fail('merge: --by takes only "user" (the owner said to merge)');
  const byUser = flags.by === 'user';
  const away = byUser ? byUserRefused() : null;
  if (away) fail(`merge: ${away}`);
  const reason = 'force' in flags ? String(flags.force ?? '').trim() : null;
  if (reason !== null && (!reason || reason.startsWith('--'))) fail('merge: --force needs a reason: --force "<why the pull request merges without these points>"');
  if (reason !== null && !byUser) fail('merge: --force needs --by user: only the owner merges without a point of the definition of done');
  const opened = readLedger(ledger).filter((e) => e.type === 'git.finish' && e.pr_url).at(-1)?.pr_url;
  const pr = flags.pr ?? /\/pull\/(\d+)/.exec(opened ?? '')?.[1];
  if (!pr || !/^\d+$/.test(String(pr))) fail('merge: no pull request known for this topic (cx-git finish opened none): pass --pr <number>');
  const record = (commit) => {
    try {
      return recordMerge(specDir, repo, { pr: Number(pr), merged: () => ({ verified: true, detail: `PR ${pr} merged${commit ? ` as ${commit}` : ''}` }) });
    } catch (e) {
      return fail(`merge: pull request ${pr} is merged, but the merge was not recorded (run cx-exec postmerge): ${e.message}`);
    }
  };

  const wait = (kind, detail, next) => {
    append(ledger, { type: 'git.merge.wait', spec: spec.id, pr: Number(pr), kind, detail });
    try { publishTopic(specDir); } catch { }
    out({ ok: false, merged: false, pr: Number(pr), wait: kind, detail, next });
    process.stderr.write(`cx-git: merge of pull request ${pr} waits (${kind}): ${detail}\n`);
    process.exit(2);
  };
  mergeLock(repo, spec.id, (held) => wait(
    'merge',
    `topic ${held?.topic ?? 'unknown'} holds the merge of this repo${held?.at ? ` since ${held.at}` : ''}. Run the command again when it has ended`,
    NEXT.waitMerge,
  ));
  const merged = (o) => out({ ...o, next: o.record?.reopened ? NEXT.mergedRedGate : NEXT.merged });

  const view = prView(pr, cwd);
  if (view.state === 'MERGED') return merged({ ok: true, merged: true, pr: Number(pr), already: true, commit: view.mergeCommit?.oid ?? null, record: record(view.mergeCommit?.oid) });
  if (view.state !== 'OPEN') fail(`merge: pull request ${pr} is ${String(view.state).toLowerCase()}, not open`);
  if (view.mergeable === 'CONFLICTING') {
    wait(
      'conflict',
      `pull request ${pr} conflicts with ${view.baseRefName}. Resolve it in the work tree of the topic (merge origin/${view.baseRefName}), `
        + `run the gate again, push, then run this command again`,
      NEXT.waitConflict,
    );
  }

  const result = dod(specDir, { repo: cwd });
  const missing = [
    ...result.tickets.flatMap((t) => t.points.filter((p) => p.state === 'fail').map((p) => ({ id: `${t.id} ${p.id}`, note: p.note }))),
    ...result.topic.filter((p) => MERGE_POINTS.includes(p.id) && p.state === 'fail').map((p) => ({ id: p.id, note: p.note })),
  ];
  const head = git(cwd, ['rev-parse', 'HEAD']);
  if (head !== view.headRefOid) {
    missing.push({
      id: 'merge.head',
      note: `the pull request is at ${short(view.headRefOid)}, the work dir at ${short(head)}: push what is local, or pull what was pushed`,
    });
  }
  const check = checkState(view.statusCheckRollup);
  if (check.state === 'red' || (check.state === 'running' && reason !== null)) missing.push({ id: 'merge.check', note: check.detail });
  if (check.state === 'none' && gitTry(repo, ['config', '--get', 'cx.requireCheck']) === 'true') {
    const command = gitTry(repo, ['config', '--get', 'cx.checkCommand']) || 'the local check of this repo';
    missing.push({ id: 'merge.check', note: `the pull request has no check and this repo asks for one (cx.requireCheck): run ${command} after the last push` });
  }
  const base = `origin/${view.baseRefName}`;
  if (gitTry(cwd, ['fetch', '-q', 'origin', view.baseRefName]) === null) fail(`merge: git fetch origin ${view.baseRefName} failed, so it is unknown whether the branch is behind its base`);
  const behind = spawnSync('git', ['merge-base', '--is-ancestor', base, 'HEAD'], { windowsHide: true, cwd, encoding: 'utf8' }).status !== 0;
  if (behind && reason !== null) missing.push({ id: 'merge.base', note: `the branch is behind ${base}` });
  if (missing.length && reason === null) {
    out({ ok: false, merged: false, pr: Number(pr), missing: missing.map((p) => p.id), next: mergeRefusedNext(missing.map((p) => p.id)) });
    fail(`merge refused, pull request ${pr} is not ready (${missing.map((p) => `${p.id}: ${p.note}`).join('; ')}). Fix it; only on the owner's word: --by user --force "<reason>"`);
  }
  if (behind && reason === null) {
    runGh(['pr', 'update-branch', String(pr)], cwd);
    wait(
      'check',
      `the branch was behind ${base} and is updated on the host. Pull it into the work tree (git pull --ff-only), `
        + `run the gate again on the new content, and run this command again when the check has ended`,
      NEXT.waitCheckBehind,
    );
  }
  if (check.state === 'running' && reason === null) wait('check', `${check.detail}. Run the command again when the check has ended`, NEXT.waitCheck);
  if (!byUser) {
    const session = process.env.CLAUDE_CODE_SESSION_ID || '';
    const waitUser = (detail) => {
      if (unattended(awayState(session))) notifyWaiting(specDir, `merge.${pr}`, `pull request ${pr} waits for you: ${detail}`);
      wait('user', detail, NEXT.waitUser);
    };
    const never = neverByMode(specDir, spec, cwd, repo, view);
    if (never.length) waitUser(`never merged by the mode of the session: ${never.join('; ')}. Ask the owner, then run again with --by user`);
    const mode = readSession(session)?.mode ?? null;
    if (mode !== 'bypassPermissions') waitUser(`the session is ${mode ? `in ${mode} mode` : 'not known'}, not in bypassPermissions mode. Ask the owner, then run again with --by user`);
  }

  const override = missing.length ? { reason, points: missing } : null;
  if (override) {
    append(ledger, { type: 'dod.override', spec: spec.id, at: 'merge', reason: override.reason, points: override.points });
    const tmp = mkdtempSync(join(tmpdir(), 'cx-pr-'));
    try {
      writeFileSync(join(tmp, 'comment.md'), [
        'Merged although the definition of done of the topic does not hold.',
        '',
        `Reason: ${override.reason}`,
        ...override.points.map((p) => `- ${p.id}: ${p.note}`),
        '',
      ].join('\n'));
      runGh(['pr', 'comment', String(pr), '--body-file', join(tmp, 'comment.md')], cwd);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const method = ['squash', 'merge', 'rebase'].find((m) => m === gitTry(repo, ['config', '--get', 'cx.mergeMethod'])) ?? 'squash';
  runGh(['pr', 'merge', String(pr), `--${method}`], cwd);
  const commit = prView(pr, cwd).mergeCommit?.oid ?? null;
  append(ledger, { type: 'git.merge', spec: spec.id, pr: Number(pr), by: byUser ? 'user' : 'mode', method, commit, check: check.state });
  merged({ ok: true, merged: true, pr: Number(pr), by: byUser ? 'user' : 'mode', method, commit, ...(override ? { override } : {}), record: record(commit) });
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, flags } = parseArgs(rest);
const CMDS = { start, commit, finish, merge };
if (!CMDS[cmd]) {
  fail('usage: cx-git start|commit|finish|merge <spec-dir> --repo <path> [start: --no-worktree [--keep-branch]] '
    + '[finish: --no-push --force "<reason>"] [merge: --pr <n> --by user --force "<reason>"]');
}
if (!pos[0]) fail('missing <spec-dir>');
CMDS[cmd](normPath(pos[0]), flags, pos);
