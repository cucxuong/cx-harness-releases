import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGED, REQ_ID, frontmatter, parseRequirements } from '../lib/specdoc.mjs';
import { evidenceConf, trackedE2eMaps } from '../lib/evidence.mjs';
import { conventionsRepo } from '../lib/launch.mjs';
import { WORK_IDS, workKind } from '../lib/work.mjs';
import {
  TICKETS_DIR, TICKET_ID, planCommitNone, TOPIC_FILE, isTopicDir, readApprovals, readTickets, sectionLines, ticketsDir, topicFm, topicText,
} from '../lib/topic.mjs';

const FOLDER = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
export const PLAN_COLUMNS_FROM = '2026-10-30';
export const PLAN_BLOCKS_FROM = '2026-11-02';
export const TESTER_FROM = '2026-11-25';
const BLOCK_LINES = [['files', /^\s*-\s*files:/im], ['context', /^\s*-\s*context:/im], ['steps', /^\s*-\s*steps:/im], ['done when', /^\s*-\s*done when:/im]];

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const cleanPath = (v) => String(v ?? '').trim().replace(/^[`'"]|[`'"]$/g, '').trim();
function repoOf(meta, text) {
  for (const k of ['worktree', 'repo', 'code_repo', 'code-repo']) if (cleanPath(meta[k])) return cleanPath(meta[k]);
  return conventionsRepo(text);
}

export function lintSpec(dir, { plan } = {}) {
  const errors = [];
  const warnings = [];
  const err = (file, line, msg) => errors.push({ file, line, msg });
  const root = resolve(dir);
  const name = basename(root);
  if (!FOLDER.test(name)) err('.', 0, `folder name "${name}" is not YYYY-MM-DD-<slug>`);
  if (!existsSync(root)) return { ok: false, errors: [{ file: '.', line: 0, msg: 'spec dir not found' }] };
  if (!isTopicDir(root)) {
    err(TOPIC_FILE, 0, `missing ${TOPIC_FILE}`);
    return { ok: false, errors };
  }

  const text = topicText(root);
  const fm = frontmatter(text);
  if (!fm) err(TOPIC_FILE, 1, 'missing frontmatter');
  else if (fm.id !== name) err(TOPIC_FILE, 1, `frontmatter id "${fm.id}" != folder name "${name}"`);
  const meta = topicFm(root);
  const spike = meta.level === 'spike';
  const created = meta.created ?? '';
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(created);
  const planOn = plan ?? readApprovals(meta).some((a) => a.what === 'plan');

  const work = String(meta.work ?? '').trim();
  const workLine = text.split(/\r?\n/).findIndex((l) => l.startsWith('work:')) + 1;
  if (work && spike) err(TOPIC_FILE, workLine, 'a spike has no kind of work');
  else if (work && !workKind(work)) err(TOPIC_FILE, workLine, `work "${work}" is not a kind of work (${WORK_IDS.join('|')})`);
  else if (!work && !spike && 'work' in meta) err(TOPIC_FILE, workLine, `work is empty: name the kind of work (cx-spec set-work <dir> <${WORK_IDS.join('|')}>)`);

  for (const e of evidenceConf(text).errors) err(TOPIC_FILE, e.line, e.msg);
  if (/^## Conventions/m.test(text) && !/^Code repo, branch, test command/m.test(text)) {
    const hasFm = ['repo', 'code_repo', 'code-repo', 'worktree'].some((k) => String(meta[k] ?? '').trim());
    if (!hasFm && !conventionsRepo(text)) {
      err(
        TOPIC_FILE,
        text.split(/\r?\n/).findIndex((l) => /^## Conventions/.test(l)) + 1,
        '## Conventions has no absolute code repo path (write ``Code repo `<absolute path>` ``) and frontmatter has no repo, code_repo or worktree',
      );
    }
  }

  if (planOn && dated && created >= TESTER_FROM) {
    const keys = evidenceConf(text).conf;
    if (!keys?.e2e || !keys?.e2eMap) {
      const repo = repoOf(meta, text);
      const maps = repo && isDir(repo) ? trackedE2eMaps(repo) : null;
      if (maps === null) warnings.push({ file: TOPIC_FILE, line: 0, msg: `e2e keys check skipped: code repo ${repo ? `${repo} is not a readable git repo` : 'not found'}` });
      else if (maps.length) {
        const line = text.split(/\r?\n/).findIndex((l) => /^## Conventions/.test(l)) + 1;
        err(TOPIC_FILE, line, `Conventions lack the e2e or e2e-map key though the repo tracks ${maps.join(', ')}: without the keys cx-exec gate selects no e2e spec`);
      }
    }
  }

  if (existsSync(ticketsDir(root))) {
    for (const f of readdirSync(ticketsDir(root))) {
      if (!f.endsWith('.md') || !TICKET_ID.test(f.slice(0, -3))) err(`${TICKETS_DIR}/${f}`, 0, 'file name must be <ticket id>.md (T<n> or T<n>.<m>, no zero padding)');
    }
  }
  const tickets = readTickets(root);
  if (spike && tickets.length) err(TICKETS_DIR, 0, 'a spike has no tickets');
  if (!spike && !tickets.length && meta.status && meta.status !== 'draft') err(TICKETS_DIR, 0, 'the topic has no tickets');

  const ids = new Set(tickets.map((t) => t.id));
  const seen = new Map();
  for (const t of tickets) {
    if (!frontmatter(t.text)) { err(t.file, 1, 'missing frontmatter'); continue; }
    if (t.fm.id !== t.id) err(t.file, 1, `frontmatter id "${t.fm.id ?? ''}" != file name "${t.id}"`);
    if (!String(t.title).trim()) err(t.file, 1, `${t.id}: title is empty`);

    const all = t.text.split(/\r?\n/);
    const start = all.findIndex((l) => l.trim().toLowerCase() === '## requirements');
    const body = sectionLines(t.text, 'Requirements');
    const mine = new Set();
    for (const { id, line } of parseRequirements(body.join('\n'))) {
      const at = start + 1 + line;
      if (CHANGED.test(body[line - 1])) {
        let i = line - 2;
        while (i >= 0 && (!body[i].trim() || /^\s+\S/.test(body[i]))) i--;
        if (i < 0 || !new RegExp(`^- ${id.replace('.', '\\.')}(\\s|$)`).test(body[i])) err(t.file, at, `${id} changed: line must follow requirement ${id}`);
        continue;
      }
      if (!REQ_ID.test(id)) { err(t.file, at, `bad requirement id ${id} (no zero padding)`); continue; }
      if (mine.has(id)) { err(t.file, at, `duplicate requirement id ${id}`); continue; }
      mine.add(id);
      if (!t.id.includes('.') && id.split('.')[0] !== `R${t.id.slice(1)}`) err(t.file, at, `${id}: requirements of ${t.id} are numbered R${t.id.slice(1)}.<m>`);
      const text1 = t.requirements.find((r) => r.id === id)?.text ?? '';
      const first = seen.get(id);
      if (first && first.text !== text1) err(t.file, at, `requirement ${id} differs from ${first.file}`);
      else if (!first) seen.set(id, { file: t.file, text: text1 });
    }
    if (!t.id.includes('.') && !mine.size) err(t.file, start < 0 ? 1 : start + 1, `${t.id}: no requirement`);
    for (const d of t.depends) if (!ids.has(d)) err(t.file, 1, `${t.id}: depends on unknown ${d}`);

    if (!planOn) continue;
    if (planCommitNone(t.plan) === '') err(t.file, 1, `${t.id}: "- commit: none" needs a reason (- commit: none <reason>)`);
    if (dated && created >= PLAN_BLOCKS_FROM) {
      for (const [label, re] of BLOCK_LINES) if (!re.test(t.plan)) err(t.file, 1, `${t.id}: plan lacks "${label}"`);
    }
    const tester = String(t.tester ?? '').trim();
    if (/^none$/i.test(tester)) err(t.file, 1, `${t.id}: "tester: none" needs a reason (tester: none <reason>)`);
    else if (dated && created >= TESTER_FROM && /^L[23]$/.test(String(meta.level ?? '')) && !/^(yes|none\s+\S.*)$/i.test(tester)) err(t.file, 1, `${t.id}: tester must be yes or none <reason>`);
    if (dated && created >= PLAN_COLUMNS_FROM) {
      if (!/^(yes|no)$/.test(t.tdd)) err(t.file, 1, `${t.id}: tdd must be yes|no`);
      if (!/^(pack|coordinator)$/.test(t.ctx)) err(t.file, 1, `${t.id}: ctx must be pack|coordinator`);
      if (!/^\d+k?$/i.test(t.budget)) err(t.file, 1, `${t.id}: budget must be expected tokens (e.g. 60000 or 60k)`);
    }
  }
  if (planOn && work === 'bugfix' && tickets.length && !tickets.some((t) => /^yes$/i.test(t.tdd))) {
    err(TICKETS_DIR, 0, 'a bugfix topic needs one ticket with tdd: yes (the test that reproduces the bug)');
  }
  return warnings.length ? { ok: errors.length === 0, errors, warnings } : { ok: errors.length === 0, errors };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) {
    console.error('usage: lint-spec.mjs <topic-dir> [--plan]');
    process.exit(2);
  }
  const res = lintSpec(dir, args.includes('--plan') ? { plan: true } : {});
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
