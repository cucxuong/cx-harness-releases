import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { append, tail } from '../lib/ledger.mjs';
import { syncSpecStatus } from '../lib/specStatus.mjs';
import { deferredWait } from '../lib/deferred.mjs';
import { acceptanceFile, acceptanceLines, acceptanceMarkdown } from '../lib/dod.mjs';
import { CHANGED, parseRequirements } from '../lib/specdoc.mjs';
import {
  LOOSE_REQUIREMENTS, TICKETS_DIR, TICKET_ID, TOPIC_FILE, isTopicDir, readApprovals, readTickets, requirementTexts, sectionLines, setTopicFields,
  topicDirs, topicFm, topicText,
} from '../lib/topic.mjs';
import { cxHome, normPath } from '../lib/paths.mjs';
import { listProjects, projectPath, resolveProject } from '../lib/project.mjs';
import { noteModel, readSession, updateSession } from '../lib/session.mjs';
import { AWAY_ACTIONS, setAway } from '../lib/away.mjs';
import { attachSession } from '../lib/attach.mjs';
import { loadEnv } from '../lib/env.mjs';
import { boardFile, publishTopic, writeBoard } from '../lib/board.mjs';
import { decide, resolve as resolveDecision } from '../lib/decide.mjs';
import { loadEvents, median } from '../lib/signals.mjs';
import { NEXT, closeNext, convergeNext, ctxNext, waitNext } from '../lib/next.mjs';
import {
  AREAS_DIR, AREA_INDEX, NOT_RECORD_LEVEL, RECORD_FILE, commitRecord, draftFor, recordBlock, recordLevel, recordMarkdown, recordState, topicIds, writeDraft,
} from '../lib/repoRecord.mjs';
import { cleanupMerged } from '../lib/mergedCleanup.mjs';
import { autoHandoff, writeHandoff } from '../lib/handoff.mjs';

const RESUME_MAX = 4000;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
function fail(msg) {
  process.stderr.write(`cx-state: ${msg}\n`);
  process.exit(1);
}
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--all') flags.all = true;
    else if (argv[i] === '--archived') flags.archived = true;
    else if (argv[i] === '--merged') flags.merged = true;
    else if (argv[i] === '--clear') flags.clear = true;
    else if (argv[i] === '--force') flags.force = true;
    else if (argv[i] === '--full') flags.full = true;
    else if (argv[i] === '--coordinator') flags.coordinator = true;
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

function workspacePath(flags) {
  const w = flags.project;
  if (w) {
    if (projectPath(w)) return projectPath(w);
    if (existsSync(w)) return normPath(w);
    fail(`unknown project: ${w}`);
  }
  const r = resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID });
  if (!r) fail('no project resolved');
  return r.path;
}

const specDirs = (wsPath) => topicDirs(wsPath);

const kind = (s) => s.toLowerCase().split(/[\s:(]/)[0] || 'pending';
const isDone = (r) => kind(r.status) === 'done';
const CLOSED = new Set(['done', 'deferred', 'abandoned', 'skipped', 'blocked', 'running']);

function nextOpen(rows, now = Date.now()) {
  const done = new Set(rows.filter(isDone).map((r) => r.id));
  return rows.find((r) => kind(r.status) === 'deferred'
    ? deferredWait(r, done, now).met
    : !CLOSED.has(kind(r.status)) && r.depends.every((d) => done.has(d))) ?? null;
}

export function specInfo(dir) {
  const fm = topicFm(dir);
  const rows = readTickets(dir);
  const last = tail(join(dir, 'ledger.jsonl'), 1)[0];
  const next = readApprovals(fm).some((a) => a.what === 'plan') ? nextOpen(rows) : null;
  return {
    id: fm.id || fm.spec || basename(dir), level: fm.level ?? null, status: fm.status ?? null,
    ...(fm.archived ? { archived: fm.archived } : {}),
    ...(fm.converged ? { converged: fm.converged } : {}),
    next: next ? next.id : null, continue: !!next,
    blocked: rows.filter((r) => kind(r.status) === 'blocked').map((r) => r.id),
    last_event: last?.ts ?? null, dir: normPath(dir), fm, rows,
  };
}

function spikeInfo(s) {
  const first = sectionLines(topicText(s.dir), 'Next').find((l) => l.trim()) ?? '';
  const next = /^(spec|drop)\b/.exec(first.trim())?.[1] ?? null;
  return { id: s.id, status: s.status, next, ...(s.archived ? { archived: s.archived } : {}), last_event: s.last_event, dir: s.dir };
}

function cmdStatus({ flags }) {
  const specs = [];
  const spikes = [];
  const add = (d, tag) => {
    const { fm, rows, ...s } = specInfo(d);
    if (s.archived && !flags.archived) return;
    if (s.level === 'spike') spikes.push({ ...tag, ...spikeInfo(s) });
    else specs.push({ ...tag, ...s });
  };
  if (flags.all) {
    for (const { name, path } of listProjects()) {
      for (const d of specDirs(path)) add(d, { workspace: name });
    }
    return out({ workspace: null, specs, spikes });
  }
  const ws = workspacePath(flags);
  for (const d of specDirs(ws)) add(d, {});
  out({ workspace: ws, specs, spikes });
}

function cmdBoard({ flags }) {
  const ws = workspacePath(flags);
  writeBoard(ws);
  if (!existsSync(boardFile(ws))) fail('board not written');
  out({ ok: true, board: normPath(boardFile(ws)) });
}

function findSpec(arg, flags) {
  if (arg) {
    const p = resolve(arg);
    if (isTopicDir(p)) return p;
  }
  const dirs = specDirs(workspacePath(flags));
  if (arg) {
    const hit = dirs.find((d) => basename(d) === arg) ?? dirs.find((d) => basename(d).includes(arg));
    if (!hit) fail(`spec not found: ${arg}`);
    return hit;
  }
  const open = dirs.filter((d) => {
    const s = specInfo(d);
    return s.level !== 'spike' && !['done', 'abandoned'].includes(s.status);
  });
  if (!open.length) fail('no open spec');
  return open[open.length - 1];
}

const clip = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '~' : s);
const evLine = (e, n) =>
  clip([e.ts?.slice(5, 16).replace('T', ' '), e.type, e.task, e.status, e.commit].filter(Boolean).join(' '), n);

function buildPack(info, handoff, events, cap) {
  const rows = info.rows.filter((r) => !isDone(r));
  const shown = rows.slice(0, cap.rows).map((r) =>
    `${r.id} ${r.tier} [${clip(r.status || 'pending', 24)}]${r.depends.length ? ` dep:${r.depends.join(',')}` : ''} ${clip(r.task, cap.title)}`);
  if (rows.length > shown.length) shown.push(`+${rows.length - shown.length} more not done`);
  const fm = Object.fromEntries(Object.entries(info.fm).map(([k, v]) => [k, clip(v, 80)]));
  return {
    spec: info.id, dir: info.dir, frontmatter: fm,
    done: info.rows.length - rows.length, next: info.next, continue: info.continue, tasks: shown,
    handoff: clip(handoff.replace(/\n{2,}/g, '\n').trim(), cap.handoff),
    ledger: events.slice(-cap.events).map((e) => evLine(e, 70)),
  };
}

export function resumePack(dir) {
  const info = specInfo(dir);
  const handoff = read(join(dir, 'handoff.md'));
  const events = tail(join(dir, 'ledger.jsonl'), 10);
  const caps = [
    { rows: 999, title: 70, handoff: 1200, events: 10 },
    { rows: 999, title: 50, handoff: 900, events: 10 },
    { rows: 999, title: 36, handoff: 700, events: 6 },
    { rows: 999, title: 24, handoff: 500, events: 4 },
    { rows: 30, title: 24, handoff: 400, events: 3 },
    { rows: 20, title: 20, handoff: 300, events: 3 },
    { rows: 12, title: 20, handoff: 200, events: 2 },
    { rows: 8, title: 16, handoff: 120, events: 1 },
  ];
  let pack;
  for (const cap of caps) {
    pack = buildPack(info, handoff, events, cap);
    if (JSON.stringify(pack).length < RESUME_MAX) break;
  }
  return pack;
}

function cmdResume({ pos, flags }) {
  const dir = findSpec(pos[0], flags);
  const { rows } = specInfo(dir);
  const closing = rows.length > 0 && rows.every(isDone) && !read(join(dir, 'ledger.jsonl')).includes('"spec.merged"');
  const designPaths = /^\s*[-*]\s*`?design-paths`?\s*:/m.test(sectionLines(topicText(dir), 'Conventions').join('\n'));
  out({ ...resumePack(dir), ...(closing ? { close: closeNext(designPaths) } : {}) });
}

function git(cwd, args) {
  const r = spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

function reqMap(text) {
  const lines = text.split(/\r?\n/);
  const map = new Map();
  for (const { id, line } of parseRequirements(text)) {
    if (CHANGED.test(lines[line - 1])) continue;
    let t = lines[line - 1];
    for (let i = line; i < lines.length && /^\s+\S/.test(lines[i]); i++) t += '\n' + lines[i];
    map.set(id, t.replace(/\s+/g, ' ').trim());
  }
  return map;
}

async function cmdImpact({ pos, flags }) {
  if (!pos[0]) fail('usage: impact <spec-dir> [--since <git-rev>]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const rev = flags.since || 'HEAD';
  const top = git(dir, ['rev-parse', '--show-toplevel'])?.trim();
  if (!top) fail(`not in a git repo: ${dir}`);
  const prefix = (git(dir, ['rev-parse', '--show-prefix']) ?? '').trim();
  if (git(top, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]) === null) fail(`unknown rev: ${rev}`);

  const reqs = (text) => sectionLines(text, 'Requirements').join('\n');
  const now = [...readTickets(dir).map((t) => reqs(t.text)), sectionLines(topicText(dir), LOOSE_REQUIREMENTS).join('\n')];
  const old = [sectionLines(git(top, ['show', `${rev}:${prefix}${TOPIC_FILE}`]) ?? '', LOOSE_REQUIREMENTS).join('\n')];
  const before = new Map();
  for (const p of (git(top, ['ls-tree', '--name-only', rev, '--', `${prefix}${TICKETS_DIR}/`]) ?? '').split('\n').filter(Boolean)) {
    const id = basename(p).replace(/\.md$/, '');
    if (!p.endsWith('.md') || !TICKET_ID.test(id)) continue;
    const text = reqs(git(top, ['show', `${rev}:${p}`]) ?? '');
    old.push(text);
    before.set(id, [...reqMap(text).keys()]);
  }
  const mapOf = (texts) => {
    const all = new Map();
    for (const t of texts) for (const [k, v] of reqMap(t)) all.set(k, v);
    return all;
  };
  const a = mapOf(old);
  const b = mapOf(now);
  const byNum = (x, y) => x.localeCompare(y, undefined, { numeric: true });
  const added = [...b.keys()].filter((k) => !a.has(k)).sort(byNum);
  const removed = [...a.keys()].filter((k) => !b.has(k)).sort(byNum);
  const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k)).sort(byNum);
  const ids = new Set([...added, ...removed, ...changed]);

  const { tasks, decisions } = await impactTasks({ dir, before, ids, changed, added, removed });
  out({ rev, changed, added, removed, tasks, decisions });
}

export async function impactTasks({ dir, before = new Map(), ids, changed, added, removed, env, backends }) {
  const ws = resolve(dir, '..', '..');
  const tasks = [];
  const decisions = {};
  for (const r of readTickets(dir)) {
    const hit = [...new Set([...r.requirements.map((x) => x.id), ...(before.get(r.id) ?? [])])].filter((id) => ids.has(id))
      .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
    let d = null;
    try {
      d = await decide({ point: 'spec.impact', workspace: ws, env, backends, input: { changed, added, removed, task: { id: r.id, title: r.task, covers: r.covers } } });
    } catch { }
    const byDecision = d?.mode === 'on' && d.label === 'affected';
    if (hit.length || byDecision) tasks.push({ id: r.id, status: r.status, covers: hit });
    if (d?.id) {
      decisions[r.id] = d.id;
      resolveDecision(d.id, hit.length ? 'affected' : 'unaffected', ws);
    }
  }
  return { tasks, decisions };
}

const NOTE_WORD = /\b(waived|decided|changed|not done)\b/i;
const REPORT_KEY = /^(TASK|STATUS|FILES|EVIDENCE-RED|EVIDENCE|REVIEW|DESIGN|APPRUN|NOTES):\s*(.*)$/;

function decisionLines(text) {
  const res = [];
  let sec = null;
  let fence = false;
  for (const raw of text.split(/\r?\n/)) {
    let l = raw.trim();
    if (l.startsWith('```')) { fence = !fence; continue; }
    if (fence) continue;
    const k = REPORT_KEY.exec(l);
    const h = /^##\s+(.+)$/.exec(l);
    if (k) { sec = k[1]; l = k[2].trim(); }
    else if (h) { sec = h[1].trim().toUpperCase(); continue; }
    if (/^(-\s*)?skipped\b/i.test(l)) continue;
    if (sec === 'NOTES') {
      const code = [];
      const parts = l.replace(/`[^`]*`/g, (c) => `\u0001${code.push(c) - 1}\u0002`).split(/(?<=[.;])(?<!\b(?:e\.g|i\.e|vs)\.)\s+/);
      for (const p of parts) {
        const s = p.replace(/\u0001(\d+)\u0002/g, (_, i) => code[i]).trim();
        if (NOTE_WORD.test(s)) res.push(s);
      }
    } else if (sec === 'REVIEW' && !k && !/\[resolved\]\s*$/i.test(l)) {
      if (/\[waived:[^\]]*\]\s*$/i.test(l) || /\bchanged:|\bnot done\b/i.test(l)) res.push(l);
    }
  }
  return res;
}

function convergeWorkDir(dir, flags) {
  const wt = String(topicFm(dir).worktree ?? '').trim();
  if (wt && existsSync(wt)) return normPath(wt);
  return flags.repo && existsSync(flags.repo) ? normPath(flags.repo) : null;
}

function cmdConverge({ pos, flags }) {
  if (!pos[0]) {
    fail('usage: converge <spec-dir> [--repo <path>] [--docs \'{"draft":true,"skip":[{"ids":"D1 D3","why":"<reason>"}]}\' '
      + '| --record \'{"changed":N,"decisions":M,"acceptance":[{"line":1,"evidence":"..."}]}\']');
  }
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const { rows } = specInfo(dir);
  const open = rows.filter((r) => !isDone(r)).map((r) => r.id);
  if (open.length) fail(`converge refused, tasks not done: ${open.join(', ')}`);
  if ('record' in flags) return recordConverge(dir, flags.record);
  if ('docs' in flags) return docsConverge(dir, flags);

  const evDir = join(dir, 'evidence');
  const byTask = new Map();
  for (const n of existsSync(evDir) ? readdirSync(evDir).sort() : []) {
    const m = /^(T\d+(?:\.\d+)?)(\.report)?\.md$/.exec(n);
    if (!m) continue;
    const t = byTask.get(m[1]) ?? { files: [], notes: [] };
    t.files.push(`evidence/${n}`);
    for (const l of decisionLines(read(join(evDir, n)))) if (!t.notes.includes(`${m[1]}: ${l}`)) t.notes.push(`${m[1]}: ${l}`);
    byTask.set(m[1], t);
  }
  const ids = [...requirementTexts(dir).keys()];
  const uniq = (xs) => [...new Set(xs)];
  const requirements = ids.map((id) => {
    const ev = rows.filter((r) => r.requirements.some((x) => x.id === id)).map((r) => byTask.get(r.id)).filter(Boolean);
    return { id, evidence: uniq(ev.flatMap((t) => t.files)), notes: uniq(ev.flatMap((t) => t.notes)) };
  });
  const byNum = (x, y) => x.localeCompare(y, undefined, { numeric: true });
  const decisions = uniq([...byTask.keys()].sort(byNum).flatMap((k) => byTask.get(k).notes));
  out({
    requirements, decisions_in_exec: decisions, next: convergeNext(),
    acceptance: acceptanceLines(topicText(dir)),
    suggested: {
      changed: requirements.filter((r) => r.notes.some((n) => /\[waived:|\bchanged:|\bnot done\b/i.test(n))).map((r) => r.id),
      appended_decisions: decisions.filter((l) => /\bdecided\b/i.test(l)),
    },
    record: recordBlock(dir, convergeWorkDir(dir, flags), topicFm(dir).id || basename(dir)),
  });
}

function docsConverge(dir, flags) {
  const raw = flags.docs || '{}';
  let rec = null;
  try { rec = JSON.parse(raw); } catch { }
  const skips = rec?.skip ?? [];
  if (!rec || typeof rec !== 'object' || !Array.isArray(skips) || skips.some((s) => !s || (typeof s.ids !== 'string' && !Array.isArray(s.ids)))) {
    fail(`--docs needs '{"skip":[{"ids":"D1 D3","why":"<reason>"}]}', got: ${raw}`);
  }
  const id = topicFm(dir).id || basename(dir);
  const ledger = join(dir, 'ledger.jsonl');
  if (!recordLevel(dir)) {
    append(ledger, { type: 'record', applies: false, reason: 'level', carried: 0, skipped: 0, sha: null });
    return out({ ok: true, applies: false, reason: NOT_RECORD_LEVEL, carried: 0, skipped: 0, sha: null, next: NEXT.recorded });
  }
  if (rec.draft !== undefined && rec.draft !== true && rec.draft !== false) fail(`--docs "draft" is true or false, got: ${JSON.stringify(rec.draft)}`);
  const work = convergeWorkDir(dir, flags);
  if (!work) fail('converge --docs needs a work dir: the topic has no worktree; pass --repo <path>');
  if (!existsSync(join(work, AREA_INDEX))) {
    append(ledger, { type: 'record', applies: false, carried: 0, skipped: 0, sha: null });
    return out({ ok: true, applies: false, work_dir: work, carried: 0, skipped: 0, sha: null, next: NEXT.recorded });
  }
  const { ids } = topicIds(dir);
  const skipped = new Map();
  const items = [];
  for (const s of skips) {
    const list = (Array.isArray(s.ids) ? s.ids : String(s.ids).split(/[\s,]+/)).map(String).filter(Boolean);
    const why = String(s.why ?? '').trim();
    if (!why) items.push(`the skip of ${list.join(' ')} has no why`);
    for (const x of list) {
      if (!ids.includes(x)) items.push(`the skip names ${x}, which the topic does not have`);
      else if (why) skipped.set(x, why);
    }
  }
  let drafted = [];
  if (rec.draft === true && !items.length) {
    drafted = draftFor(dir, work, id, skipped);
    writeDraft(work, drafted);
  }
  const s = recordState(dir, work, id, skipped);
  items.unshift(...s.problems);
  items.push(...s.missing.map((x) => `${x} is neither carried (from ${id} ${x}) nor skipped`), ...s.replaced);
  if (items.length) {
    fail(`converge --docs refused: ${items.join('; ')}. Write or edit the entries in ${AREAS_DIR}/ of ${work}, or skip an id with a reason, then run it again`);
  }
  let sha = null;
  try { sha = commitRecord(work, id); } catch (e) { fail(`converge --docs: ${e.message}`); }
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'evidence', RECORD_FILE), recordMarkdown(id, new Date().toISOString().slice(0, 10), s.ids, s.carried, skipped));
  const carried = s.ids.filter((x) => s.carried.has(x)).length;
  const skippedCount = s.ids.length - carried;
  append(ledger, { type: 'record', carried, skipped: skippedCount, sha });
  const draftedIds = drafted.length ? { drafted: drafted.map((d) => `${d.id} -> ${d.entry}`) } : {};
  out({ ok: true, applies: true, work_dir: work, carried, skipped: skippedCount, ...draftedIds, sha, record: `evidence/${RECORD_FILE}`, next: NEXT.recorded });
}

function recordConverge(dir, raw) {
  let rec = null;
  try { rec = JSON.parse(raw); } catch { }
  const count = (v) => Number.isInteger(v) && v >= 0;
  if (!rec || !count(rec.changed) || !count(rec.decisions)) fail(`--record needs '{"changed":N,"decisions":M}' with counts >= 0, got: ${raw}`);
  const text = topicText(dir);
  if (!/^---\r?\n/.test(text)) fail(`no frontmatter in ${join(dir, TOPIC_FILE)}`);
  const lines = acceptanceLines(text);
  const given = rec.acceptance ?? [];
  if (!Array.isArray(given) || given.some((a) => !a || !Number.isInteger(a.line) || typeof a.evidence !== 'string')) fail('--record "acceptance" needs [{"line":<number>,"evidence":"<text>"}]');
  const unknown = given.filter((a) => !lines.some((l) => l.line === a.line)).map((a) => a.line);
  if (unknown.length) fail(`--record "acceptance" names line ${unknown.join(', ')}, but ## Acceptance has ${lines.length} line${lines.length === 1 ? '' : 's'}`);
  const rows = lines.map((l) => ({ ...l, evidence: (given.findLast((a) => a.line === l.line)?.evidence ?? '').trim() }));
  const bare = rows.filter((r) => !r.evidence);
  if (bare.length) {
    fail(`converge --record refused, Acceptance lines with no evidence (DoD topic.acceptance): ${bare.map((r) => `${r.line} "${r.text}"`).join('; ')}. `
      + 'Pass "acceptance":[{"line":<number>,"evidence":"<what was checked and what it showed>"}] in --record, one entry per line (cx-state converge lists them)');
  }
  const date = new Date().toISOString().slice(0, 10);
  if (rows.length) {
    mkdirSync(join(dir, 'evidence'), { recursive: true });
    writeFileSync(acceptanceFile(dir), acceptanceMarkdown(topicFm(dir).id || basename(dir), date, rows));
  }
  setTopicFields(dir, { converged: date });
  const ev = append(join(dir, 'ledger.jsonl'), { type: 'converge', changed: rec.changed, decisions: rec.decisions, ...(rows.length ? { acceptance: rows.length } : {}) });
  publishTopic(dir);
  out({ ok: true, converged: date, event: ev.id });
}

function cmdCheckpoint({ pos, flags }) {
  if (!pos[0] || flags.state == null || flags.next == null) fail('usage: checkpoint <spec-dir> --state "..." --next "..." [--open "..."]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const now = new Date().toISOString();
  const ev = writeHandoff(dir, { state: flags.state, next: flags.next, open: flags.open, now });
  const specStatus = syncSpecStatus(dir);
  publishTopic(dir);
  out({ ok: true, handoff: join(dir, 'handoff.md'), event: ev.id, updated: now, ...(specStatus && { spec_status: specStatus }) });
}

function cmdIdle({ pos }) {
  if (!pos[0]) fail('usage: idle <spec-dir>');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const { rows, next } = specInfo(dir);
  if (next) fail(`idle refused: task ${next} can run, continue with it`);
  const running = rows.find((r) => kind(r.status) === 'running');
  if (running) fail(`idle refused: task ${running.id} is running, wait for its report`);
  const done = new Set(rows.filter(isDone).map((r) => r.id));
  const now = Date.now();
  const deferred = rows.filter((r) => kind(r.status) === 'deferred').map((r) => {
    const { met, ...wait } = deferredWait(r, done, now);
    return { task: r.id, reason: r.status, ...wait };
  });
  if (!deferred.length) fail('idle refused: no deferred task left; exec.idle is only for "only deferred tasks remain"');
  const file = join(dir, 'ledger.jsonl');
  const last = tail(file, 1)[0];
  if (last?.type === 'exec.idle' && JSON.stringify(last.deferred) === JSON.stringify(deferred)) {
    return out({ ok: true, event: last.id, deferred, deduped: true });
  }
  const ev = append(file, { type: 'exec.idle', deferred });
  out({ ok: true, event: ev.id, deferred });
}

function cmdAttach({ pos, flags }) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
  if (!pos[0] || !id) fail('usage: attach <spec> --session <id> [--coordinator]');
  const dir = findSpec(pos[0], flags);
  attachSession(id, dir, { coordinator: !!flags.coordinator });
  writeBoard(dirname(dirname(dir)));
  out({ ok: true, session: id, spec: dir });
}

function cmdDetach({ pos, flags }) {
  const caller = process.env.CLAUDE_CODE_SESSION_ID;
  const id = flags.session || caller;
  if (!pos[0] || !id) fail('usage: detach <spec-dir> --session <id> [--force]');
  if (caller && caller !== id && !flags.force) fail(`session ${id} is not the current session ${caller}; pass --force to detach it`);
  const dir = findSpec(pos[0], flags);
  const s = readSession(id);
  const detached = !!s?.spec && (normPath(s.spec).toLowerCase() === normPath(dir).toLowerCase() || basename(s.spec) === basename(dir));
  if (detached) {
    updateSession(id, { spec: null, cli_pid: null, cli_start: null, compact_due: null, coordinator: null });
    writeBoard(dirname(dirname(dir)));
  }
  out({ ok: true, spec: dir, session: id, detached });
}

function readLedger(file) {
  if (!existsSync(file)) return [];
  const evs = [];
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { evs.push(JSON.parse(l)); } catch { }
  }
  return evs;
}

function readJsonSafe(f) {
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
}

function sideSessions(dir) {
  const want = normPath(dir).toLowerCase();
  const sdir = join(cxHome(), 'state', 'sessions');
  const attached = new Set();
  if (existsSync(sdir)) {
    for (const n of readdirSync(sdir)) {
      if (!n.endsWith('.json')) continue;
      const s = readJsonSafe(join(sdir, n));
      if (s?.spec && normPath(s.spec).toLowerCase() === want) attached.add(n.slice(0, -5));
    }
  }
  const store = readJsonSafe(join(cxHome(), 'app', 'sessions.json'));
  if (!store || typeof store !== 'object' || !attached.size) return [];
  return Object.entries(store).filter(([, m]) => m && attached.has(m.parentId)).map(([id, m]) => ({ session: id, parent: m.parentId }));
}

function cmdCleanup({ pos, flags }) {
  if (!pos[0]) fail('usage: cleanup <spec-dir> [--merged]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const running = new Map();
  for (const e of readLedger(join(dir, 'ledger.jsonl'))) {
    if (e.type === 'task.start' && e.kind === 'agent') running.set(e.task, e);
    else if (e.type === 'task.end') running.delete(e.task);
  }
  const workers = [...running.values()].map((e) => ({ task: e.task, worker: e.worker ?? null }));
  const removed = [];
  for (const n of readdirSync(dir)) {
    if (n === '.tmp' || n.endsWith('.tmp')) {
      rmSync(join(dir, n), { recursive: true, force: true });
      removed.push(n);
    }
  }
  const res = {
    ok: true, stop_workers: workers, close_side_sessions: sideSessions(dir), removed_temp: removed,
    merged: !!flags.merged, worktree_removed: null, branch_removed: null,
  };
  if (flags.merged) Object.assign(res, cleanupMerged(dir, topicFm(dir), readLedger(join(dir, 'ledger.jsonl'))));
  out(res);
}

const MIN = 60 * 1000;
const READING_MAX_AGE_MS = 10 * MIN;

function durations(events) {
  const plans = new Map();
  const tierOf = (e) => {
    if (e.tier) return e.tier;
    if (!e._src) return null;
    const d = dirname(e._src);
    if (!plans.has(d)) plans.set(d, readTickets(d));
    return plans.get(d).find((r) => r.id === e.task)?.tier || null;
  };
  const starts = new Map();
  const by = new Map();
  for (const e of [...events].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))) {
    if (!e.task) continue;
    const key = `${e._src ?? ''}|${e.task}`;
    if (e.type === 'task.start') starts.set(key, e);
    else if (e.type === 'task.end' && starts.has(key)) {
      const s = starts.get(key);
      starts.delete(key);
      const ms = Date.parse(e.ts) - Date.parse(s.ts);
      const tier = tierOf(e);
      if (!tier || !(ms >= 0)) continue;
      const k = `${tier}/${s.kind ?? e.kind ?? 'agent'}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(ms);
    }
  }
  return by;
}

export function waitDecision({ dir, tokens, ttlMin = 60, idle = 40000, now = Date.now() }) {
  const running = new Map();
  for (const e of readLedger(join(dir, 'ledger.jsonl'))) {
    if (e.type === 'task.start' && e.kind !== 'inline') running.set(e.task, e);
    else if (e.type === 'task.end') running.delete(e.task);
  }
  const threshold = Math.max(0, ttlMin - 5);
  const base = { tokens, idle, threshold_min: threshold, wait_min: null };
  if (!running.size) return { ...base, compact_due: false, reason: 'no running workers', workers: [] };
  const p50 = durations(loadEvents(resolve(dir, '..', '..')));
  const rows = readTickets(dir);
  const workers = [...running.values()].map((s) => {
    const tier = rows.find((r) => r.id === s.task)?.tier || null;
    const kind = s.kind ?? 'agent';
    const xs = tier ? p50.get(`${tier}/${kind}`) : null;
    const p = xs?.length ? median(xs) : null;
    const left = p == null ? null : Math.max(0, p - (now - Date.parse(s.ts)));
    return { task: s.task, tier, kind, p50_min: p == null ? null : +(p / MIN).toFixed(1), remaining_min: left == null ? null : +(left / MIN).toFixed(1) };
  });
  const unknown = workers.filter((w) => w.remaining_min == null);
  if (unknown.length) return { ...base, compact_due: false, reason: `no p50 for ${unknown.map((w) => `${w.task} ${w.tier ?? '?'}/${w.kind}`).join(', ')}`, workers };
  const wait = Math.min(...workers.map((w) => w.remaining_min));
  const res = { ...base, wait_min: wait, workers };
  if (wait < threshold) return { ...res, compact_due: false, reason: `wait ${wait} min < ${threshold} min` };
  if (!(tokens >= idle)) return { ...res, compact_due: false, reason: `context ${tokens} < CX_CTX_IDLE ${idle}` };
  return { ...res, compact_due: true, reason: `wait ${wait} min >= ${threshold} min, context ${tokens} >= ${idle}` };
}

const envNum = (v, d) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

function ctxInput({ dir, flags, id }) {
  const reading = id ? readSession(id)?.context : null;
  let raw = flags.tokens;
  let source = 'flag';
  if (raw === undefined) {
    source = 'statusline';
    raw = Number(reading?.at) >= Date.now() - READING_MAX_AGE_MS ? reading.tokens : undefined;
  }
  const tokens = raw == null || raw === '' ? NaN : Number(raw);
  if (flags.tokens !== undefined && !(tokens >= 0)) fail(`bad --tokens: ${flags.tokens}`);
  const env = loadEnv({ workspace: resolve(dir, '..', '..') }).values;
  return {
    tokens, source: tokens >= 0 ? source : 'unknown', env, idle: envNum(env.CX_CTX_IDLE, 40000),
    window: Number(reading?.window) > 0 ? Number(reading.window) : null,
  };
}

function cmdWait({ pos, flags }) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
  if (!id) fail('usage: wait <spec-dir> --session <id> [--tokens <n>] | wait --session <id> --clear');  if (flags.clear) {
    updateSession(id, { compact_due: null });
    return out({ ok: true, session: id, cleared: true });
  }
  if (!pos[0]) fail('usage: wait <spec-dir> --session <id> [--tokens <n>]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const { tokens, idle, env } = ctxInput({ dir, flags, id });
  const d = tokens >= 0
    ? waitDecision({ dir, tokens, ttlMin: envNum(env.CX_CACHE_TTL_MIN, 60), idle })
    : { tokens: null, compact_due: false, reason: 'context unknown: no --tokens and no statusline reading in the last 10 min', wait_min: null, workers: [] };
  const handoff = autoHandoff(dir);
  if (d.wait_min != null && tokens >= 0) {
    const workers = d.workers.map((w) => w.task).sort().join(',');
    const prev = readLedger(join(dir, 'ledger.jsonl')).filter((e) => e.type === 'wait.decision' && e.session === id).pop();
    if (!prev || prev.workers !== workers || prev.compact_due !== d.compact_due) {
      append(join(dir, 'ledger.jsonl'), { type: 'wait.decision', session: id, workers, tokens, wait_min: d.wait_min, threshold_min: d.threshold_min, idle: d.idle, compact_due: d.compact_due });
    }
  }
  updateSession(id, { compact_due: d.compact_due ? { at: new Date().toISOString(), spec: normPath(dir), tokens, wait_min: d.wait_min } : null });
  out({ ok: true, session: id, ...d, handoff: { state: handoff.state, next: handoff.next }, next: waitNext() });
}

const TASK_REPORT_TOKENS = 1500;
export function ctxDigest({ dir, tokens, source, window, idle = 40000, session }) {
  const foldable = [];
  for (const e of readLedger(join(dir, 'ledger.jsonl'))) {
    if (e.type === 'context.compact') { if (e.result === 'done' && (!session || e.session === session)) foldable.length = 0; }
    else if (e.type === 'task.end' && e.status === 'done' && e.kind !== 'inline' && e.task) {
      foldable.push({ kind: 'task', ref: e.task, approx_tokens: Number(e.report_tokens) > 0 ? Number(e.report_tokens) : TASK_REPORT_TOKENS });
    }
    else if (e.type === 'tool.output' && e.ref && Number(e.tokens) > 0) foldable.push({ kind: 'tool_output', ref: e.ref, approx_tokens: Number(e.tokens) });
  }
  const suggest = !foldable.length ? 'none' : tokens >= idle ? 'compact' : 'fold';
  return { tokens: tokens >= 0 ? tokens : null, source, window: window ?? null, foldable, suggest };
}

function cmdCtx({ pos, flags }) {
  if (!pos[0]) fail('usage: ctx <spec-dir> [--tokens <n>] [--session <id>]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
  const { tokens, source, window, idle } = ctxInput({ dir, flags, id });
  const d = ctxDigest({ dir, tokens, source, window, idle, session: id });
  out({ ok: true, ...d, next: ctxNext(d.suggest) });
}

const RECALL_LINES = 40;
const RECALL_EVENTS = 20;
const RECALL_FIELD = 300;
function cmdRecall({ pos, flags }) {
  if (!pos[0] || !pos[1]) fail('usage: recall <spec-dir> <task-id> [--full]');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const id = pos[1];
  if (!/^T\d+(\.\d+)*$/.test(id)) fail(`bad task id: ${id} (usage: recall <spec-dir> T<n>[.<n>] [--full])`);
  const evFile = join(dir, 'evidence', `${id}.md`);
  const repFile = join(dir, 'evidence', `${id}.report.md`);
  const lines = existsSync(evFile) ? readFileSync(evFile, 'utf8').split('\n') : null;
  const cut = !flags.full && lines && lines.length > RECALL_LINES;
  let events = readLedger(join(dir, 'ledger.jsonl')).filter((e) => e.task === id);
  let eventsCut = !flags.full && events.length > RECALL_EVENTS;
  if (eventsCut) events = events.slice(-RECALL_EVENTS);
  if (!flags.full) {
    events = events.map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => {
      if (typeof v === 'string' && v.length > RECALL_FIELD) { eventsCut = true; return [k, `${v.slice(0, RECALL_FIELD)}...`]; }
      return [k, v];
    })));
  }
  out({
    ok: true, task: id, evidence_path: normPath(evFile),
    evidence: lines ? (cut ? lines.slice(0, RECALL_LINES) : lines).join('\n') : null,
    truncated: Boolean(cut || eventsCut), events,
    report: existsSync(repFile) ? normPath(repFile) : null,
  });
}

function cmdModel({ flags }) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
  if (!id || !flags.model) fail('usage: model --session <id> --model <model>');
  out({ ok: true, session: id, ...noteModel(id, flags.model) });
}

function cmdAway({ pos, flags }) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID;
  if (!id || !AWAY_ACTIONS.includes(pos[0])) fail(`usage: away <${AWAY_ACTIONS.join('|')}> --session <id>`);
  out({ ok: true, session: id, ...setAway(id, pos[0]) });
}

function cmdResolve({ pos, flags }) {
  if (pos.length !== 2) fail('usage: resolve <decision-id> <label> [--project <w>]');
  const r = resolveDecision(pos[0], pos[1], workspacePath(flags));
  out({ ok: true, ref: pos[0], label: pos[1], event: r.id });
}

function cmdAsk({ pos, flags }) {
  const options = String(flags.options ?? '').split('|').map((s) => s.trim()).filter(Boolean);
  if (!pos[0] || !flags.task || !flags.question || !options.length) fail('usage: ask <spec-dir> --task <id> --question <text> --options "<a>|<b>[|...]"');
  const dir = resolve(pos[0]);
  if (!existsSync(dir)) fail(`no such dir: ${dir}`);
  const ref = `d-${randomUUID().slice(0, 8)}`;
  const ev = append(join(dir, 'ledger.jsonl'), { type: 'decision.pending', ref, task: flags.task, question: flags.question, options });
  out({ ok: true, ref, event: ev.id });
}

function cmdAnswer({ pos }) {
  if (pos.length !== 3) fail('usage: answer <spec-dir> <decision-id> <label>');
  const file = join(resolve(pos[0]), 'ledger.jsonl');
  const open = new Set();
  for (const l of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    try {
      const e = JSON.parse(l);
      if (e.type === 'decision.pending') open.add(e.ref);
      else if (e.type === 'decision.resolved') open.delete(e.ref);
    } catch { }
  }
  if (!open.has(pos[1])) fail(`decision not pending: ${pos[1]}`);
  const ev = append(file, { type: 'decision.resolved', ref: pos[1], label: pos[2] });
  out({ ok: true, ref: pos[1], label: pos[2], event: ev.id });
}

const commands = {
  ask: cmdAsk, answer: cmdAnswer, resolve: cmdResolve, status: cmdStatus, board: cmdBoard, resume: cmdResume, impact: cmdImpact,
  converge: cmdConverge, checkpoint: cmdCheckpoint, idle: cmdIdle, attach: cmdAttach, detach: cmdDetach, cleanup: cmdCleanup,
  wait: cmdWait, ctx: cmdCtx, recall: cmdRecall, model: cmdModel, away: cmdAway,
};
const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!commands[cmd]) fail(`usage: cx-state <${Object.keys(commands).join('|')}>`);
  commands[cmd](parseArgs(rest));
}
