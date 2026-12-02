import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join, posix } from 'node:path';
import { commandKey, contentKey, evidenceConf } from './evidence.mjs';
import { statusKind } from './progress.mjs';
import { AREA_INDEX, RECORD_FILE, readRecordFile, recordSkip, recordState, topicIds } from './repoRecord.mjs';
import { retroState } from './retroNumbers.mjs';
import { coveredLater, gateCover } from './runRecord.mjs';
import { lockedFiles, needsTester, testerRecord } from './tester.mjs';
import { planCommitNone, readTickets, sectionBody, sectionLines, topicFm, topicText } from './topic.mjs';
import { isProductChange, readSteps, topicWork } from './work.mjs';

const NO_WORK = 'the topic names no kind of work';

export const TICKET_POINTS = [
  { id: 'ticket.requirements', title: 'Every requirement of the ticket is met', by: 'cx-reviewer compares the diff with each requirement; section Review of evidence/<ticket>.md' },
  { id: 'ticket.evidence', title: 'The evidence command exits 0 and was really run', by: 'evidence.run record written by cx-exec run; cx-exec verify' },
  { id: 'ticket.kind', title: 'Evidence of the kind of work', by: 'bugfix: the red run of the reproducing test, recorded by cx-exec run and asked for by cx-exec verify' },
  { id: 'ticket.tester', title: 'Tests written first by the tester from the requirements', by: 'cx-tester; cx-exec tests records the files and their hashes; cx-git commit refuses a changed one' },
  { id: 'ticket.findings', title: 'Review findings are fixed, or waived with a reason', by: 'cx-exec verify; waived lines listed in the pull request' },
  { id: 'ticket.design', title: 'Interface work: no Blocker or High finding of the design critic is open', by: 'cx-design-critic; section Design of evidence/<ticket>.md; cx-exec verify' },
  { id: 'ticket.commit', title: 'One commit that carries the ticket id', by: 'cx-git commit; cx-exec done' },
  { id: 'ticket.recorded', title: 'The result is recorded', by: 'cx-exec done: evidence/<ticket>.md, section Result, ledger task.end' },
];

export const TOPIC_POINTS = [
  { id: 'topic.tickets', title: 'Every ticket is done; a skipped, abandoned or deferred one has a reason', by: 'cx-state converge' },
  { id: 'topic.gate', title: 'The full tests and the selected e2e are green on the head of the branch', by: 'cx-exec gate, cx-exec run --gate: evidence.run with gate: true' },
  { id: 'topic.acceptance', title: 'Every line of Acceptance has evidence', by: 'cx-state converge --record: evidence/acceptance.md' },
  { id: 'topic.converged', title: 'The spec matches what shipped', by: 'cx-state converge --record: converged date in topic.md' },
  { id: 'topic.record', title: 'The decisions and requirements of the topic are in the repository', by: 'cx-state converge --docs' },
  {
    id: 'topic.kind',
    title: 'Evidence of the kind of work, for the whole topic',
    by: 'by the kind (cx-spec work): the red run of a bugfix, evidence/reconcile.md, evidence/measure.md, the green gate before a refactor; cx-git finish',
  },
  { id: 'topic.pr', title: 'The pull request is open and its check is green', by: 'cx-git finish; the check of the pull request' },
  { id: 'topic.human', title: 'The steps of the person for this kind of work are done', by: 'cx-spec step: a record per step of the kind (cx-spec work); cx-git merge' },
  { id: 'topic.merged', title: 'The person allowed the merge and the merge is real', by: 'cx-exec postmerge, after gh says the pull request is merged' },
  { id: 'topic.retro', title: 'The retro holds the numbers and the knowledge learned', by: 'retro.md with no pending line (cx-retro numbers)' },
  { id: 'topic.cleanup', title: 'Cleaned up: the worktree and the branch are gone after the merge', by: 'cx-state cleanup --merged' },
];

const read = (f) => { try { return existsSync(f) ? readFileSync(f, 'utf8') : ''; } catch { return ''; } };
const jsonl = (f) => read(f).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const CLOSED = /\[(resolved|waived:\s*\S[^\]]*)\]\s*$/i;
const NOT_DONE = new Set(['skipped', 'abandoned', 'deferred']);
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

export function waivedFindings(dir) {
  const found = [];
  for (const t of readTickets(dir)) {
    const ev = read(join(dir, 'evidence', `${t.id}.md`));
    for (const name of ['Review', 'Design']) {
      for (const raw of sectionLines(ev, name)) {
        const line = raw.trim().replace(/^-\s+/, '');
        if (/\[waived:\s*\S/i.test(line) && !/^skipped\b/i.test(line)) found.push({ ticket: t.id, line });
      }
    }
  }
  return found;
}

export function acceptanceLines(planText) {
  return sectionLines(planText, 'Acceptance').filter((l) => /^\s*-\s+\S/.test(l)).map((l, i) => ({ line: i + 1, text: l.trim().replace(/^-\s+/, '') }));
}

export const acceptanceFile = (dir) => join(dir, 'evidence', 'acceptance.md');

export function acceptanceMarkdown(id, date, rows) {
  const one = (s) => String(s).replace(/\s+/g, ' ').trim();
  return [
    `# Acceptance of ${id}`, '',
    `Recorded by cx-state converge --record on ${date}: what was checked for each line of the Acceptance section, and what it showed.`, '',
    ...rows.flatMap((r) => [`## ${r.line}`, `- line: ${one(r.text)}`, `- evidence: ${one(r.evidence)}`, '']),
  ].join('\n');
}

export function readAcceptance(dir) {
  const found = new Map();
  let line = null;
  for (const l of read(acceptanceFile(dir)).split(/\r?\n/)) {
    const a = /^- line: (.*)$/.exec(l);
    if (a) { line = a[1].trim(); continue; }
    const e = /^- evidence: (.*)$/.exec(l);
    if (e && line !== null) { if (e[1].trim()) found.set(line, e[1].trim()); line = null; }
  }
  return found;
}

export function designPaths(planText) {
  for (const l of sectionLines(planText, 'Conventions')) {
    const m = /^-\s*design-paths:\s*(.+)$/.exec(l.trim());
    if (m) return m[1].replace(/\(.*?\)\s*$/, '').split(/[,\s]+/).map((g) => g.replace(/`/g, '').trim()).filter(Boolean);
  }
  return [];
}

export function reportedCommand(command) {
  const m = /\bcx-exec(?:\.mjs)?["']?\s+run\s[^]*?\s--\s+([^]+)$/.exec(String(command ?? ''));
  if (!m) return String(command ?? '').trim();
  const toks = JSON.parse(commandKey(m[1].trim()));
  return toks.length === 1 ? toks[0] : m[1].trim();
}

const pass = (note) => ({ state: 'pass', ...(note ? { note } : {}) });
const fail = (note) => ({ state: 'fail', note });
const na = (note) => ({ state: 'na', note });
const withPoints = (points, results) => points.map((p) => ({ ...p, ...results[p.id] }));

function evidenceFacts(text) {
  const field = (name) => new RegExp(`^- ${name}: (.*)$`, 'm').exec(text)?.[1].trim() ?? null;
  const exit = field('exit code');
  return {
    command: field('command'),
    exit: exit === null || exit === 'n/a' ? null : Number(exit),
    files: (field('files') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    unrecorded: field('evidence') === 'inline-unrecorded',
  };
}


function redThenGreen(events, id) {
  const runs = events.filter((e) => e.type === 'evidence.run' && e.task === id);
  const red = runs.findIndex((e) => e.exit !== 0);
  return red >= 0 && runs.slice(red + 1).some((e) => e.exit === 0);
}
const isTdd = (ticket) => /^yes$/i.test(String(ticket.tdd ?? ''));

export const startedWithDod2 = (events, id) => Number(events.find((e) => e.type === 'task.start' && e.task === id)?.dod) >= 2;

function testerPoint(dir, ticket, ctx, n, sha) {
  const none = /^none(?:\s+(\S.*))?$/i.exec(String(ticket.tester ?? '').trim());
  if (none) return na(none[1] ? `tester: none ${none[1]}` : 'tester: none');
  if (!needsTester(dir, ticket)) return na(n < 2 ? `level ${ctx.level}: no tester` : 'the plan has no tester: yes');
  const rec = testerRecord(dir, ticket.id);
  if (!rec) return fail('tester: yes and no tester.tests record (cx-exec tests)');
  if (!sha) return pass('not looked up: no commit');
  if (ctx.merged) return pass('not looked up: the branch is merged');
  if (!ctx.repo) return pass('not looked up: no repo given');
  const changed = lockedFiles(dir, ticket.id).filter((f) => {
    const blob = git(ctx.repo, ['rev-parse', `${sha}:${String(f.path).replace(/\\/g, '/')}`]);
    return blob.status !== 0 || blob.stdout.trim() !== f.hash;
  });
  return changed.length ? fail(`not the tester's file in commit ${sha}: ${changed.map((f) => f.path).join(', ')}`) : pass();
}

function beforeAfterRows(dir, name, first) {
  const file = join(dir, 'evidence', name);
  if (!existsSync(file)) return null;
  const rows = read(file).split(/\r?\n/).filter((l) => /^\s*\|/.test(l))
    .map((l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
    .filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c)));
  const head = (rows[0] ?? []).map((c) => c.toLowerCase());
  if (head[0] !== first || head[1] !== 'before' || head[2] !== 'after') return { error: `evidence/${name} needs a table with the header | ${first} | before | after |` };
  return { rows: rows.slice(1) };
}

function kindEvidence(dir, ctx) {
  const work = ctx.work;
  if (work.id === 'bugfix') {
    const proved = ctx.tickets.filter((t) => statusKind(t.status) === 'done' && isTdd(t) && redThenGreen(ctx.events, t.id));
    return proved.length ? pass(`reproduced and fixed in ${proved.map((t) => t.id).join(', ')}`) : fail('no done ticket with tdd: yes has a failed run of its test recorded before the green run');
  }
  if (work.id === 'migration' || work.id === 'optimize') {
    const [name, first] = work.id === 'migration' ? ['reconcile.md', 'what'] : ['measure.md', 'metric'];
    const table = beforeAfterRows(dir, name, first);
    if (!table) return fail(`no evidence/${name} (a table | ${first} | before | after |)`);
    if (table.error) return fail(table.error);
    if (!table.rows.length) return fail(`evidence/${name} holds no row`);
    const bad = work.id === 'migration'
      ? table.rows.filter(([, before, after]) => !before || before !== after)
      : table.rows.filter(([, before, after]) => !/\d/.test(before ?? '') || !/\d/.test(after ?? ''));
    if (bad.length) return fail(`${work.id === 'migration' ? 'before and after differ' : 'no number before or after'}: ${bad.map(([what]) => what || '(no name)').join(', ')}`);
    return pass(`${table.rows.length} row${table.rows.length === 1 ? '' : 's'} in evidence/${name}`);
  }
  if (work.id === 'refactor') {
    const full = evidenceConf(ctx.planText).conf?.testFull;
    if (!full) return na('Conventions hold no test-full command');
    const firstEnd = ctx.events.findIndex((e) => e.type === 'task.end' && isProductChange(e.files));
    const before = firstEnd < 0 ? ctx.events : ctx.events.slice(0, firstEnd);
    const green = before.some((e) => e.type === 'evidence.run' && e.gate === true && e.exit === 0 && commandKey(String(e.command ?? '')) === commandKey(full));
    return green
      ? pass('the full tests were green before the first ticket ended')
      : fail(`no green gate run of the full tests before the first ticket ended (cx-exec run <dir> <ticket> --gate -- "${full}" before the first change)`);
  }
  return na(work.checked);
}


function designTouched(dir, planText, tickets) {
  const globs = designPaths(planText);
  if (!globs.length) return false;
  return tickets.some((t) => statusKind(t.status) === 'done'
    && evidenceFacts(read(join(dir, 'evidence', `${t.id}.md`))).files.some((f) => globs.some((g) => posix.matchesGlob(f.replace(/\\/g, '/'), g))));
}

export function personSteps(dir) {
  const fm = topicFm(dir);
  const work = topicWork(fm);
  if (!work) return [];
  const recorded = readSteps(fm);
  const design = work.steps.some((s) => s.when === 'design') && designTouched(dir, topicText(dir), readTickets(dir));
  return work.steps.filter((s) => s.when !== 'design' || design).map((s) => ({ ...s, record: recorded.findLast((r) => r.step === s.id) ?? null }));
}

function humanPoint(dir, work) {
  const asked = personSteps(dir);
  if (!asked.length) return na(`${work.id}: no step of the person besides the approvals`);
  const open = asked.filter((s) => !s.record);
  if (open.length) {
    return fail(`open: ${open.map((s) => s.id).join(', ')} (ask the person, then cx-spec step <dir> <step> --by user; `
      + `--by timeout when the person is away, --by nowait when the person said not to wait)`);
  }
  const unwaited = asked.filter((s) => s.record.by !== 'user');
  return pass(unwaited.length ? `not waited for: ${unwaited.map((s) => s.id).join(', ')}` : undefined);
}

export function ticketDod(dir, ticket, ctx) {
  const id = ticket.id;
  const kind = statusKind(ticket.status);
  if (NOT_DONE.has(kind)) {
    const why = na(`the ticket is ${kind}`);
    return withPoints(TICKET_POINTS, Object.fromEntries(TICKET_POINTS.map((p) => [p.id, why])));
  }
  const n = Number(/^L([0-3])$/.exec(ctx.level)?.[1] ?? 1);
  const dod2 = startedWithDod2(ctx.events, id);
  const asksReview = n >= 2 || (n === 1 && dod2);
  const evFile = join(dir, 'evidence', `${id}.md`);
  const ev = read(evFile);
  const facts = evidenceFacts(ev);
  const review = sectionLines(ev, 'Review').map((l) => l.trim()).filter(Boolean);
  const design = sectionLines(ev, 'Design').map((l) => l.trim()).filter(Boolean);
  const r = {};

  if (!asksReview) r['ticket.requirements'] = na(`level ${ctx.level}: no review of the diff against the requirements`);
  else if (!review.length) r['ticket.requirements'] = fail(`no Review section in evidence/${id}.md`);
  else r['ticket.requirements'] = pass(ticket.tier === 'lite' && !dod2 ? 'tier lite: the exec skill does not call the reviewer for it' : undefined);

  if (!ev) r['ticket.evidence'] = fail(`no evidence/${id}.md`);
  else if (n === 0 || !facts.command || facts.command.startsWith('n/a')) r['ticket.evidence'] = na(`level ${ctx.level}: the diff is the evidence`);
  else if (facts.exit !== 0) r['ticket.evidence'] = fail(`the evidence command ended with exit ${facts.exit ?? 'unknown'}`);
  else if (facts.unrecorded) r['ticket.evidence'] = pass('done inline: the run was not recorded');
  else {
    const want = commandKey(reportedCommand(facts.command));
    const ran = ctx.events.some((e) => e.type === 'evidence.run' && e.task === id && e.exit === 0 && commandKey(String(e.command ?? '')) === want);
    r['ticket.evidence'] = ran ? pass() : fail(`no evidence.run record with exit 0 for: ${facts.command}`);
  }

  if (!ctx.work) r['ticket.kind'] = na(NO_WORK);
  else if (ctx.work.id !== 'bugfix') r['ticket.kind'] = na(`${ctx.work.id}: the evidence of the kind is asked of the whole topic (topic.kind)`);
  else if (!isTdd(ticket)) r['ticket.kind'] = na('not the ticket that reproduces the bug (tdd is not yes)');
  else r['ticket.kind'] = redThenGreen(ctx.events, id) ? pass('red before the fix, green after') : fail('no failed run of the reproducing test recorded before the green run (cx-exec run)');

  if (!asksReview) r['ticket.findings'] = na(`level ${ctx.level}: no review`);
  else if (!review.length) r['ticket.findings'] = fail('no Review section');
  else if (review.length === 1 && /^NO FINDINGS$/i.test(review[0])) r['ticket.findings'] = pass();
  else {
    const open = review.filter((l) => !CLOSED.test(l));
    const waived = review.filter((l) => /\[waived:/i.test(l)).length;
    r['ticket.findings'] = open.length ? fail(`${open.length} finding${open.length === 1 ? '' : 's'} neither resolved nor waived`) : pass(waived ? `${waived} waived` : undefined);
  }

  const globs = designPaths(ctx.planText);
  const touched = globs.length > 0 && facts.files.some((f) => globs.some((g) => posix.matchesGlob(f.replace(/\\/g, '/'), g)));
  if (design.length) {
    const open = design.filter((l) => /^[-*\s]*(Blocker|High)\b/i.test(l) && !CLOSED.test(l));
    r['ticket.design'] = open.length ? fail(`${open.length} Blocker or High finding${open.length === 1 ? '' : 's'} open`) : pass();
  } else if (!globs.length) r['ticket.design'] = na('Conventions hold no design-paths');
  else if (!touched) r['ticket.design'] = na('no file of the ticket is under design-paths');
  else if (ticket.tier === 'lite') r['ticket.design'] = na('tier lite: the exec skill does not call the design critic for it');
  else r['ticket.design'] = fail(`files under design-paths changed and evidence/${id}.md has no Design section`);

  const sha = /^done \(([0-9a-f]{4,40})\)$/i.exec(String(ticket.status ?? ''))?.[1];
  const noCommit = /^done \(none\)$/i.test(String(ticket.status ?? '')) ? planCommitNone(ticket.plan) : null;
  if (noCommit) r['ticket.commit'] = na(`no commit by design: ${noCommit}`);
  else if (!sha) r['ticket.commit'] = fail(`status is "${ticket.status || 'pending'}", not done with a commit`);
  else if (ctx.merged) r['ticket.commit'] = pass('not looked up: the branch is merged');
  else if (!ctx.repo) r['ticket.commit'] = pass('not looked up: no repo given');
  else if (git(ctx.repo, ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) r['ticket.commit'] = fail(`commit ${sha} is not in the repo`);
  else {
    const msg = git(ctx.repo, ['log', '-1', '--format=%B', sha]).stdout ?? '';
    r['ticket.commit'] = msg.includes(`[${id}]`) ? pass() : fail(`the message of commit ${sha} does not carry [${id}]`);
  }

  r['ticket.tester'] = testerPoint(dir, ticket, ctx, n, sha);

  const missing = [];
  if (!ev) missing.push(`evidence/${id}.md`);
  if (!String(ticket.result ?? '').trim()) missing.push('section Result');
  if (!ctx.events.some((e) => e.type === 'task.end' && e.task === id && e.status === 'done')) missing.push('ledger task.end');
  r['ticket.recorded'] = missing.length ? fail(`missing: ${missing.join(', ')}`) : pass();

  return withPoints(TICKET_POINTS, r);
}

const RECORD_FROM = '2026-11-25';
const NO_INDEX = `the repository has no ${AREA_INDEX}`;

function recordPoint(dir, fm, branch, ctx) {
  const skip = recordSkip(dir, branch);
  if (skip) return na(skip);
  const events = ctx.events.filter((e) => e.type === 'record');
  if (!(String(fm.created ?? '').trim() >= RECORD_FROM) && !events.length) return na('created before the repository record');
  const file = join(dir, 'evidence', RECORD_FILE);
  if (ctx.merged) {
    if (!existsSync(file) && events.at(-1)?.applies === false) return na(NO_INDEX);
    const { named } = readRecordFile(dir);
    const missing = topicIds(dir).ids.filter((id) => !named.has(id));
    return missing.length ? fail(`evidence/${RECORD_FILE} does not name: ${missing.join(', ')}`) : pass(`read from evidence/${RECORD_FILE}: the branch is merged`);
  }
  const wt = String(fm.worktree ?? '').trim();
  const work = wt && existsSync(wt) ? wt : ctx.repo;
  if (!work) return fail('no work dir to read: the topic has no worktree and no repo is given');
  if (!existsSync(join(work, AREA_INDEX))) return na(NO_INDEX);
  const { skipped } = readRecordFile(dir);
  const s = recordState(dir, work, fm.id || basename(dir), skipped);
  const bad = [...s.problems, ...s.replaced];
  const parts = [
    s.missing.length && `not in the repository: ${s.missing.join(', ')} (write the entries, cx-state converge --docs)`,
    bad.length && `${bad.slice(0, 3).join('; ')}${bad.length > 3 ? ` and ${bad.length - 3} more` : ''}`,
  ].filter(Boolean);
  if (parts.length) return fail(parts.join('; '));
  return pass(`${s.carried.size} carried, ${s.ids.length - s.carried.size} skipped`);
}

export function topicDod(dir, ctx) {
  const fm = topicFm(dir);
  const r = {};
  const branch = String(fm.branch ?? '').trim();
  const noBranch = na('the topic has no code branch');

  const open = ctx.tickets.filter((t) => statusKind(t.status) !== 'done' && !NOT_DONE.has(statusKind(t.status)));
  const noReason = ctx.tickets.filter((t) => {
    if (!NOT_DONE.has(statusKind(t.status))) return false;
    const said = String(t.status ?? '').replace(/^\s*\w+[\s:(]*/, '').replace(/\)\s*$/, '').trim();
    return !said && !String(t.result ?? '').trim();
  });
  if (!ctx.tickets.length) r['topic.tickets'] = fail('the topic has no ticket');
  else if (open.length) r['topic.tickets'] = fail(`not closed: ${open.map((t) => `${t.id} (${statusKind(t.status)})`).join(', ')}`);
  else if (noReason.length) r['topic.tickets'] = fail(`closed with no reason: ${noReason.map((t) => t.id).join(', ')}`);
  else r['topic.tickets'] = pass();

  const conf = evidenceConf(ctx.planText).conf;
  if (!conf) r['topic.gate'] = na('Conventions hold no evidence key');
  else {
    const latest = new Map();
    for (const e of ctx.events) if (e.type === 'evidence.run' && e.gate === true) latest.set(commandKey(String(e.command ?? '')), e);
    const gateRuns = ctx.events.filter((e) => e.type === 'evidence.run' && e.gate === true);
    const runs = [...latest.values()].filter((e) => e.exit === 0 || !coveredLater(gateRuns, e));
    const by = gateCover(ctx);
    const red = runs.filter((e) => e.exit !== 0 && !by(e));
    const cur = (e) => contentKey(ctx.repo, e.command) === e.key;
    const stale = ctx.merged || !ctx.repo ? [] : runs.filter((e) => !cur(e) && !coveredLater(gateRuns, e, cur) && !by(e));
    if (!runs.length) r['topic.gate'] = fail('no gate run recorded (cx-exec run --gate)');
    else if (red.length) r['topic.gate'] = fail(`gate red: ${red.map((e) => `${e.command} (exit ${e.exit})`).join('; ')}`);
    else if (conf.testFull && !latest.has(commandKey(conf.testFull))) r['topic.gate'] = fail(`test-full was not run as a gate: ${conf.testFull}`);
    else if (stale.length) r['topic.gate'] = fail(`the content changed since the gate run of: ${stale.map((e) => e.command).join('; ')}`);
    else r['topic.gate'] = pass(ctx.merged ? 'content not compared: the branch is merged' : !ctx.repo ? 'content not compared: no repo given' : by.note());
  }

  const acceptance = acceptanceLines(ctx.planText);
  if (!acceptance.length) r['topic.acceptance'] = na('the topic has no Acceptance line');
  else {
    const recorded = readAcceptance(dir);
    const bare = acceptance.filter((a) => !recorded.has(a.text.replace(/\s+/g, ' ').trim()));
    if (!existsSync(acceptanceFile(dir))) r['topic.acceptance'] = fail('no evidence/acceptance.md (cx-state converge --record with "acceptance")');
    else r['topic.acceptance'] = bare.length ? fail(`no evidence recorded for line ${bare.map((a) => a.line).join(', ')} of Acceptance`) : pass();
  }

  r['topic.converged'] = fm.converged ? pass(`converged ${fm.converged}`) : fail('not converged (cx-state converge, then --record)');
  r['topic.record'] = recordPoint(dir, fm, branch, ctx);
  r['topic.kind'] = ctx.work ? kindEvidence(dir, ctx) : na(NO_WORK);

  const pr = ctx.events.filter((e) => e.type === 'git.finish' && e.pr_url).at(-1)?.pr_url;
  if (!branch) r['topic.pr'] = noBranch;
  else if (!pr) r['topic.pr'] = fail('no pull request opened (cx-git finish)');
  else r['topic.pr'] = pass(`${pr}; the state of its check is not read here`);

  r['topic.human'] = ctx.work ? humanPoint(dir, ctx.work) : na(NO_WORK);

  if (!branch) r['topic.merged'] = noBranch;
  else r['topic.merged'] = ctx.merged ? pass() : fail('no merge recorded (cx-exec postmerge)');

  const retro = retroState(dir);
  r['topic.retro'] = retro === 'done' ? pass() : fail(retro === 'pending' ? 'retro.md holds only the numbers' : 'no retro.md');

  if (!branch) r['topic.cleanup'] = noBranch;
  else if (!ctx.merged) r['topic.cleanup'] = na('after the merge');
  else {
    const left = [];
    if (fm.worktree && existsSync(String(fm.worktree))) left.push(`worktree ${fm.worktree}`);
    if (ctx.repo && git(ctx.repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).status === 0) left.push(`branch ${branch}`);
    r['topic.cleanup'] = left.length ? fail(`still there: ${left.join(', ')}`) : pass(ctx.repo ? undefined : 'branch not looked up: no repo given');
  }
  return withPoints(TOPIC_POINTS, r);
}

function spikeDod(dir, planText) {
  const has = (name) => sectionBody(planText, name).length > 0;
  return [
    { id: 'spike.findings', title: 'The findings answer the question', by: 'cx-spec close', ...(has('Findings') ? pass() : fail('section Findings is empty')) },
    { id: 'spike.next', title: 'What comes next is chosen', by: 'cx-spec close --next spec|drop', ...(has('Next') ? pass() : fail('section Next is empty')) },
  ];
}

export function dod(dir, { ticket, repo } = {}) {
  const fm = topicFm(dir);
  const planText = topicText(dir);
  const level = String(fm.level || 'L1');
  if (level === 'spike') {
    const topic = spikeDod(dir, planText);
    return { level, tickets: [], topic, ok: topic.every((p) => p.state !== 'fail') };
  }
  const events = jsonl(join(dir, 'ledger.jsonl'));
  const tickets = readTickets(dir);
  const ctx = { level, work: topicWork(fm), planText, events, tickets, repo: repo && existsSync(repo) ? repo : null, merged: events.some((e) => e.type === 'spec.merged') };
  const chosen = ticket ? tickets.filter((t) => t.id === ticket) : tickets;
  if (ticket && !chosen.length) throw new Error(`no ticket ${ticket} in ${dir}`);
  const rows = chosen.map((t) => ({ id: t.id, title: t.title, status: t.status || 'pending', points: ticketDod(dir, t, ctx) }));
  const topic = ticket ? [] : topicDod(dir, ctx);
  const ok = [...rows.flatMap((x) => x.points), ...topic].every((p) => p.state !== 'fail');
  return { level, tickets: rows, topic, ok };
}

const MARK = { pass: 'ok  ', fail: 'FAIL', na: 'n/a ' };

export function dodLines(result) {
  const out = [];
  const point = (p) => {
    out.push(`  ${MARK[p.state]} ${p.title}${p.note ? ` (${p.note})` : ''}`);
    out.push(`       checked by: ${p.by}`);
  };
  for (const t of result.tickets) {
    out.push(`Ticket ${t.id} ${t.title} [${t.status}]`);
    t.points.forEach(point);
  }
  if (result.topic.length) {
    out.push(result.level === 'spike' ? 'Spike' : 'Topic');
    result.topic.forEach(point);
  }
  const all = [...result.tickets.flatMap((t) => t.points), ...result.topic];
  const count = (s) => all.filter((p) => p.state === s).length;
  out.push(`${result.ok ? 'Done' : 'Not done'}: ${count('pass')} ok, ${count('fail')} failing, ${count('na')} not applicable`);
  return out;
}
