import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadEnv } from '../lib/env.mjs';
import { append, tail } from '../lib/ledger.mjs';
import { decide, resolve as resolveDecision } from '../lib/decide.mjs';
import {
  HANDOFF_FILE, TICKET_ID, TOPIC_FILE, isTopicDir, nextTicketId, readApprovals, readTicket, readTickets, removeField, sectionBody, sectionLines, setFields,
  setSection, setTicketSection, setTopicFields, ticketIds, ticketRel, topicDirs, topicFm, topicText, topicsRoot, writeTicket, writeTopicText,
} from '../lib/topic.mjs';
import { projectPath, resolveProject } from '../lib/project.mjs';
import { normPath } from '../lib/paths.mjs';
import { lintSpec } from './lint-spec.mjs';
import { isOpen, mirror } from '../lib/mirror.mjs';
import { publishTopic } from '../lib/board.mjs';
import { WORK, WORK_IDS, readSteps, topicWork, workKind } from '../lib/work.mjs';
import { attachSession, attachedElsewhere } from '../lib/attach.mjs';
import { byUserRefused, notifyWaiting } from '../lib/away.mjs';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'topic');

export { readApprovals, setFields };
const LEVELS = ['L1', 'L2', 'L3', 'spike'];
const NEXT = { spec: 'spec: run /cx:spec from the findings above.', drop: 'drop: no follow-up.' };
const BY = ['user', 'timeout', 'nowait'];
const CLOSED = ['done', 'abandoned'];
const ARCHIVABLE = [...CLOSED, 'implemented', 'closed'];
const MAX_LINES = 10;

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--force') flags.force = true;
    else if (argv[i] === '--keep-branch') flags['keep-branch'] = true;
    else if (argv[i] === '--dry-run') flags['dry-run'] = true;
    else if (argv[i] === '--asked' || argv[i] === '--done') flags[argv[i].slice(2)] = true;
    else if (argv[i] === '--req') (flags.req ??= []).push(argv[++i]);
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
function fail(msg) {
  process.stderr.write(`cx-spec: ${msg}\n`);
  process.exit(1);
}

function waitsForUser(dir, key, msg) {
  notifyWaiting(dir, key, msg);
  fail(msg);
}

function workspace(flags) {
  if (flags.project) {
    const path = projectPath(flags.project);
    if (!path) fail(`unknown project: ${flags.project}`);
    return { name: flags.project, path };
  }
  const ws = resolveProject({ cwd: process.cwd(), sessionId: flags.session });
  if (!ws) fail('no project resolved; pass --project');
  return ws;
}

function specDir(arg, flags) {
  if (!arg) fail('missing <spec-dir>');
  if (isTopicDir(arg)) return resolve(arg);
  const dir = join(topicsRoot(workspace(flags).path), arg);
  if (!isTopicDir(dir)) fail(`spec not found: ${arg}`);
  return dir;
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function cmdNew({ pos, flags }) {
  const [slug] = pos;
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail('usage: new <slug> [--level L2] [--work <kind>] [--project w] [--session id]');
  const level = flags.level || 'L2';
  if (!LEVELS.includes(level)) fail(`level must be one of ${LEVELS.join('|')}`);
  const work = 'work' in flags ? workKind(flags.work) : null;
  if ('work' in flags && level === 'spike') fail('a spike has no kind of work: its shape is not known yet');
  if ('work' in flags && !work) fail(`--work must be one of ${WORK_IDS.join('|')}`);
  const ws = workspace(flags);
  const created = today();
  const id = `${created}-${slug}`;
  const dir = join(topicsRoot(ws.path), id);
  if (existsSync(dir)) fail(`spec exists: ${dir}`);
  const vars = { id, title: slug.replace(/-/g, ' '), level, created, project: ws.name, work: work?.id ?? '' };
  mkdirSync(dir, { recursive: true });
  const fill = (name) => readFileSync(join(TEMPLATES, name), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
  writeTopicText(dir, fill(level === 'spike' ? 'spike.md' : TOPIC_FILE));
  writeFileSync(join(dir, HANDOFF_FILE), fill(HANDOFF_FILE));
  const files = [TOPIC_FILE, HANDOFF_FILE];
  if (flags.decision) resolveDecision(flags.decision, level === 'L1' ? 'L1-plan' : level, ws.path);
  publishTopic(dir);
  out({ ok: true, id, dir, level, ...(level !== 'spike' && { work }), workspace: ws.name, files, templates: TEMPLATES, open: openTopics(ws.path, id) });
}

const OPEN_MAX = 20;
const GOAL_MAX = 160;

function openTopics(wsPath, selfId) {
  const list = [];
  for (const dir of topicDirs(wsPath).reverse()) {
    if (basename(dir) === selfId) continue;
    try {
      const fm = topicFm(dir);
      if (!isOpen(fm)) continue;
      const goal = sectionBody(topicText(dir), 'Goal').replace(/\s+/g, ' ');
      list.push({ id: basename(dir), title: fm.title ?? '', status: fm.status ?? '', goal: (/^.*?[.!?](?=\s|$)/.exec(goal)?.[0] ?? goal).slice(0, GOAL_MAX) });
    } catch {
      continue;
    }
    if (list.length === OPEN_MAX) break;
  }
  return list;
}

function cmdWork({ pos }) {
  if (!pos[0]) return out({ ok: true, kinds: WORK });
  const kind = workKind(pos[0]);
  if (!kind) fail(`unknown kind of work: ${pos[0]} (one of ${WORK_IDS.join('|')})`);
  out({ ok: true, kind });
}

function cmdStep({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const fm = topicFm(dir);
  const work = topicWork(fm);
  if (!work) fail('the topic names no kind of work, so it has no steps of the person (cx-spec set-work)');
  const step = work.steps.find((s) => s.id === pos[1]);
  if (!step) fail(`a ${work.id} topic has no step "${pos[1] ?? ''}" (${work.steps.length ? `steps: ${work.steps.map((s) => s.id).join(', ')}` : 'it has no steps'})`);
  const { by } = flags;
  if (!BY.includes(by)) fail(`usage: step <dir> <step> --by ${BY.join('|')} [--note "<text>"]`);
  if (by === 'user' && byUserRefused()) fail(`step: ${byUserRefused()}`);
  if (by !== 'user' && work.userOnly) waitsForUser(dir, `step.${step.id}`, `a step of a ${work.id} topic is recorded only on the word of the person: --by user. Step ${step.id} waits for the user`);
  const note = String(flags.note ?? '').replace(/\s+/g, ' ').trim();
  const record = { step: step.id, by, at: new Date().toISOString(), ...(note && { note }) };
  const steps = [...readSteps(fm).filter((s) => s.step !== step.id), record];
  setTopicFields(dir, { steps: JSON.stringify(steps) });
  append(join(dir, 'ledger.jsonl'), { type: 'human.step', spec: basename(dir), step: step.id, by, ...(note && { note }) });
  publishTopic(dir);
  out({ ok: true, id: basename(dir), step: step.id, by, steps });
}

function cmdSetWork({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const kind = workKind(pos[1]);
  if (!kind) fail(`usage: set-work <dir> <${WORK_IDS.join('|')}>`);
  const fm = topicFm(dir);
  if (fm.level === 'spike') fail('a spike has no kind of work: its shape is not known yet');
  if (readApprovals(fm).some((a) => a.what === 'plan')) fail('the plan is approved: the kind of work no longer changes');
  setTopicFields(dir, { work: kind.id });
  append(join(dir, 'ledger.jsonl'), { type: 'spec.work', spec: basename(dir), work: kind.id, ...(fm.work && { was: fm.work }) });
  publishTopic(dir);
  out({ ok: true, id: basename(dir), work: kind });
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function cmdTicket({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const usage = 'usage: ticket <dir> --title "<title>" [--id T<n>] [--req "<text>"]... [--reqs-file <path>] [--depends "T1 T2"]';
  if (topicFm(dir).level === 'spike') fail('a spike has no tickets');
  let reqs = (flags.req ?? []).map(oneLine);
  if (flags['reqs-file']) {
    const f = resolve(flags['reqs-file']);
    if (!existsSync(f)) fail(`--reqs-file not found: ${flags['reqs-file']}`);
    reqs = readFileSync(f, 'utf8').split(/\r?\n/).map(oneLine).filter(Boolean);
  }
  if (reqs.some((r) => !r)) fail('--req needs a text');
  const title = oneLine(flags.title);
  const existing = flags.id && TICKET_ID.test(flags.id) ? readTicket(dir, flags.id) : null;
  if (existing && !title && reqs.length) {
    if (existing.status && existing.status !== 'pending') fail(`ticket ${existing.id} is ${existing.status}: requirements are added only while it is pending`);
    const n = existing.id.slice(1);
    const used = [...existing.text.matchAll(new RegExp(`^- R${n.replace('.', '\\.')}\\.(\\d+)\\b`, 'gm'))].map((m) => Number(m[1]));
    let next = Math.max(0, ...used) + 1;
    const ids = [];
    let body = existing.requirements.length || used.length ? sectionBody(existing.text, 'Requirements') : '';
    for (const r of reqs) {
      const rid = `R${n}.${next++}`;
      ids.push(rid);
      body = `${body.replace(/\s+$/, '')}${body.trim() ? '\n' : ''}- ${rid} ${r}`;
    }
    setTicketSection(dir, existing.id, 'Requirements', body);
    publishTopic(dir);
    return out({ ok: true, id: basename(dir), ticket: existing.id, requirement: ids[ids.length - 1], requirements: ids });
  }
  if (!title) fail(usage);
  const id = flags.id || nextTicketId(dir);
  if (!TICKET_ID.test(id)) fail(`bad ticket id: ${id}`);
  if (readTicket(dir, id)) fail(`ticket exists: ${id}`);
  const ticket = { id, title };
  if (reqs.length) ticket.requirements = reqs.map((r, i) => `- R${id.slice(1)}.${i + 1} ${r}`).join('\n');
  if (flags.depends) ticket.fields = { depends: oneLine(flags.depends) };
  writeTicket(dir, ticket);
  publishTopic(dir);
  out({ ok: true, id: basename(dir), ticket: id, file: ticketRel(id) });
}

function cmdApprove({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const { what, by } = flags;
  if (!['spec', 'plan'].includes(what)) fail('--what must be spec|plan');
  if (!BY.includes(by)) fail(`--by must be ${BY.join('|')}`);
  if (by === 'user' && byUserRefused()) fail(`approve: ${byUserRefused()}`);
  const fm = topicFm(dir);
  if (fm.level === 'spike') fail('a spike is not approved; close it');
  if (by !== 'user' && topicWork(fm)?.userOnly) waitsForUser(dir, `approve.${what}`, `a ${fm.work} topic is approved only by the person: --by user. Its ${what} waits for the user`);
  if (CLOSED.includes(fm.status)) fail(`spec is ${fm.status}`);
  if (what === 'plan') {
    if (fm.status === 'draft' && fm.level !== 'L1') fail('approve the spec before the plan');
  }
  if (!planTasks(dir).length) fail('the topic has no tickets (add each with: cx-spec ticket <dir> --title "<title>")');
  const lint = lintSpec(dir, what === 'plan' ? { plan: true } : {});
  if (!lint.ok) fail(`lint failed: ${lint.errors.map((e) => `${e.file}:${e.line} ${e.msg}`).join('; ')}`);

  let attach = null;
  if (what === 'plan') {
    const session = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
    attach = { attached: false };
    if (session) {
      try {
        const other = attachedElsewhere(session, dir);
        if (other) attach.warning = `session ${session} stays attached to ${basename(other)}; this topic has no live owner`;
        else {
          attachSession(session, dir);
          attach.attached = true;
        }
      } catch (e) {
        attach = { attached: false, warning: `attach failed: ${e?.message ?? e}` };
      }
    }
  }
  const at = new Date().toISOString();
  const approvals = [...readApprovals(fm), { what, by, at }];
  const status = what === 'spec' ? 'approved' : 'planned';
  setTopicFields(dir, { status, approvals: JSON.stringify(approvals) });
  append(join(dir, 'ledger.jsonl'), { type: 'approval', spec: basename(dir), what, answered: by, status });
  const resolved = what === 'plan' ? resolveWork(dir, fm) : null;
  publishTopic(dir);
  out({ ok: true, id: basename(dir), what, by, status, approvals, ...attach, ...(resolved && { resolved }) });
}

function resolveWork(dir, fm) {
  const kind = topicWork(fm)?.id;
  const ledger = join(dir, 'ledger.jsonl');
  const events = tail(ledger, 500);
  const decided = events.filter((e) => e.type === 'spec.work.decided').at(-1);
  if (!kind || !decided?.ref || events.some((e) => e.type === 'spec.work.resolved' && e.ref === decided.ref)) return null;
  resolveDecision(decided.ref, kind, decided.workspace || dirname(dirname(dir)));
  append(ledger, { type: 'spec.work.resolved', ref: decided.ref, label: kind });
  return { ref: decided.ref, label: kind };
}

function cmdArchive({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const fm = topicFm(dir);
  if (!ARCHIVABLE.includes(fm.status) && !flags.force) fail(`spec is ${fm.status || 'unknown'}; archive only a finished spec (--force to override)`);
  if (fm.archived && !flags.force) fail(`spec is already archived (${fm.archived}); --force to re-archive`);
  const archived = new Date().toISOString();
  setTopicFields(dir, { archived });
  publishTopic(dir);
  out({ ok: true, id: basename(dir), archived });
}

function cmdUnarchive({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const text = topicText(dir);
  if (!/^---\r?\n/.test(text)) fail('missing frontmatter');
  const next = removeField(text, 'archived');
  if (next === null) fail('spec is not archived');
  writeTopicText(dir, next);
  publishTopic(dir);
  out({ ok: true, id: basename(dir) });
}

export const planTasks = (dir) => readTickets(dir);

const clip = (s, n = 160) => (s.length > n ? s.slice(0, n - 3) + '...' : s);

export function summarize(dir, what) {
  const text = topicText(dir);
  const fm = topicFm(dir);
  const lines = [`${basename(dir)} (${[fm.level || '?', topicWork(fm)?.id, fm.status || '?'].filter(Boolean).join(', ')})`];
  const goal = sectionLines(text, 'goal').map((l) => l.trim()).filter(Boolean).join(' ');
  if (goal) lines.push(`Goal: ${clip(goal)}`);

  if (what === 'spec') {
    const tickets = planTasks(dir);
    const reqs = new Set(tickets.flatMap((t) => t.requirements.map((r) => r.id))).size;
    lines.push(`Tickets: ${tickets.length}; requirements: ${reqs}`);
    const qs = sectionLines(text, 'open questions').filter((l) => /^- /.test(l)).map((l) => clip(l.slice(2).trim(), 120));
    lines.push(`Open questions: ${qs.length || 'none'}`);
    for (const q of qs) lines.push(`- ${q}`);
  } else {
    const tasks = planTasks(dir);
    const tiers = {};
    for (const t of tasks) tiers[t.tier || '?'] = (tiers[t.tier || '?'] || 0) + 1;
    lines.push(`Tasks: ${tasks.length}; tiers: ${Object.entries(tiers).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
    for (const t of tasks) lines.push(`- ${t.id} ${clip(t.task || '', 90)} [${t.tier || '?'}]`);
  }
  if (lines.length > MAX_LINES) {
    const more = lines.length - (MAX_LINES - 1);
    lines.splice(MAX_LINES - 1, lines.length, `... ${more} more`);
  }
  return lines;
}

function cmdSummary({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const fm = topicFm(dir);
  const what = flags.what || (fm.level === 'L1' || ['approved', 'planned'].includes(fm.status) ? 'plan' : 'spec');
  if (!['spec', 'plan'].includes(what)) fail('--what must be spec|plan');
  const lines = summarize(dir, what);
  const lang = loadEnv({ workspace: dirname(dirname(dir)) }).values.CX_USER_LANG;
  out({ ok: true, id: basename(dir), what, status: fm.status, lang, lines, text: lines.join('\n') });
}

function git(cwd, args) {
  const r = spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' });
  if (r.error) fail(`git: ${r.error.message}`);
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.stdout || '').trim() };
}

function cmdClose({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  if (!NEXT[flags.next]) fail('usage: close <dir> --next spec|drop [--keep-branch] [--force] [--repo <path>]');
  const text = topicText(dir);
  const fm = topicFm(dir);
  if (fm.level !== 'spike') fail(`close is for spikes; ${basename(dir)} is level ${fm.level || '?'}`);
  if (CLOSED.includes(fm.status)) fail(`spike is ${fm.status}`);
  const findings = sectionBody(text, 'findings');
  const hint = sectionBody(readFileSync(join(TEMPLATES, 'spike.md'), 'utf8'), 'findings');
  if (!findings || findings === hint) fail('## Findings is empty or still the template text; write the findings first');

  const dropBranch = fm.branch && !flags['keep-branch'];
  if (dropBranch && !/^spike\/[A-Za-z0-9][\w.-]*$/.test(fm.branch)) fail(`branch "${fm.branch}" is not a spike/<id> branch; fix branch: or pass --keep-branch`);

  let repo = flags.repo ? resolve(flags.repo) : '';
  const wt = fm.worktree ? resolve(fm.worktree) : '';
  let worktreeRemoved = false;
  if (wt && existsSync(wt)) {
    if (!repo) {
      const common = git(wt, ['rev-parse', '--git-common-dir']);
      if (!common.ok) fail(`not a git worktree: ${wt}`);
      repo = resolve(wt, common.out, '..');
    }
    const r = git(repo, ['worktree', 'remove', ...(flags.force ? ['--force'] : []), '--', wt]);
    if (!r.ok) fail(`git worktree remove failed: ${r.err}; commit the prototype (and pass --keep-branch) or pass --force`);
    worktreeRemoved = true;
  }
  let branchRemoved = false;
  if (dropBranch) {
    if (!repo) {
      const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
      if (top.ok && top.out) repo = resolve(top.out);
    }
    if (!repo) fail(`cannot find the repo of branch ${fm.branch}; pass --repo`);
    if (git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${fm.branch}`]).ok) {
      const r = git(repo, ['branch', '-D', '--', fm.branch]);
      if (!r.ok) {
        const gone = worktreeRemoved ? `the worktree ${wt} is already removed; ` : '';
        fail(`git branch -D failed: ${r.err}; ${gone}rerun close (or pass --keep-branch)`);
      }
      branchRemoved = true;
    }
  }

  writeTopicText(dir, setSection(setFields(text, { status: 'done' }), 'Next', NEXT[flags.next]));
  append(join(dir, 'ledger.jsonl'), { type: 'spike.end', spec: basename(dir), next: flags.next });
  publishTopic(dir);
  out({ ok: true, id: basename(dir), status: 'done', next: flags.next, worktree_removed: worktreeRemoved, branch_removed: branchRemoved });
}

const CRITIC_INPUT_MAX = 6000;
async function cmdCritic({ pos, flags }) {
  const dir = specDir(pos[0], flags);
  const ledger = join(dir, 'ledger.jsonl');
  const ws = dirname(dirname(dir));
  if (flags.done) {
    const objections = Number(flags.objections);
    if (!Number.isInteger(objections) || objections < 0 || !['yes', 'no'].includes(flags.changed)) fail('usage: critic <dir> --done --objections <n> --changed yes|no');
    const decided = tail(ledger, 200).filter((e) => e.type === 'spec.critic.decided').at(-1);
    append(ledger, { type: 'spec.critic', spec: basename(dir), objections, changed: flags.changed === 'yes' });
    if (decided?.ref) resolveDecision(decided.ref, flags.changed, ws);
    return out({ ok: true, id: basename(dir), objections, changed: flags.changed === 'yes', resolved: decided?.ref ?? null });
  }
  const { level } = topicFm(dir);
  let res;
  if (flags.asked) res = { run: true, why: 'the user asked for it' };
  else if (level === 'L1' || level === 'spike') res = { run: false, why: `level ${level}` };
  else if (level === 'L3') res = { run: true, why: 'level L3' };
  else {
    const text = [topicText(dir), ...ticketIds(dir).map((id) => readFileSync(join(dir, ticketRel(id)), 'utf8'))].join('\n\n').slice(0, CRITIC_INPUT_MAX);
    try {
      const d = await decide({ point: 'spec.critic', input: { spec_text: text }, workspace: ws, cwd: process.cwd(), sessionId: flags.session });
      if (d.mode !== 'on') res = { run: true, why: `spec.critic is ${d.mode}: every L2 spec gets a critic`, ref: d.id };
      else if (d.settled) res = { run: d.label === 'yes', why: `spec.critic: ${d.label}`, ref: d.id };
      else res = { run: true, why: 'spec.critic did not settle', ref: d.id };
    } catch (e) {
      res = { run: true, why: `spec.critic failed: ${e.message}` };
    }
  }
  append(ledger, { type: 'spec.critic.decided', spec: basename(dir), ...res });
  out({ ok: true, id: basename(dir), level, ...res });
}

function cmdMirror({ flags }) {
  out(mirror({ wsPath: workspace(flags).path, project: flags.folder, dryRun: !!flags['dry-run'] }));
}

const commands = {
  critic: cmdCritic, mirror: cmdMirror, work: cmdWork, 'set-work': cmdSetWork, step: cmdStep, new: cmdNew, ticket: cmdTicket,
  approve: cmdApprove, summary: cmdSummary, archive: cmdArchive, unarchive: cmdUnarchive, close: cmdClose,
};
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!commands[cmd]) fail(`usage: cx-spec <${Object.keys(commands).join('|')}>`);
  await commands[cmd](parseArgs(rest));
}
