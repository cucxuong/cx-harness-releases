import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANGED, frontmatter, parseRequirements } from './specdoc.mjs';

export const TOPICS_DIR = 'topics';
export const TOPIC_FILE = 'topic.md';
export const TICKETS_DIR = 'tickets';
export const HANDOFF_FILE = 'handoff.md';
export const LEDGER_FILE = 'ledger.jsonl';
export const TICKET_ID = /^T(0|[1-9]\d*)(\.(0|[1-9]\d*))?$/;
export const TICKET_KEYS = ['id', 'title', 'status', 'tier', 'hard', 'tdd', 'ctx', 'budget', 'depends', 'evidence'];
export const LOOSE_REQUIREMENTS = 'Requirements without a ticket';

const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

export const topicsRoot = (projectDir) => join(projectDir, TOPICS_DIR);
export const topicFile = (dir) => join(dir, TOPIC_FILE);
export const ticketsDir = (dir) => join(dir, TICKETS_DIR);
export const ticketRel = (id) => `${TICKETS_DIR}/${id}.md`;
export const ticketFile = (dir, id) => join(dir, TICKETS_DIR, `${id}.md`);
export const isTopicDir = (dir) => existsSync(topicFile(dir));

export function topicDirs(projectDir) {
  const root = topicsRoot(projectDir);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isTopicDir(join(root, d.name)))
    .map((d) => join(root, d.name))
    .sort();
}

export function ledgerFiles(projectDir) {
  const root = topicsRoot(projectDir);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(root, d.name, LEDGER_FILE))
    .filter((f) => existsSync(f))
    .sort();
}


const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

export function setFields(text, fields) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) throw new Error('missing frontmatter');
  const eol = eolOf(m[0]);
  const lines = m[1].split(/\r?\n/);
  for (const [k, v] of Object.entries(fields)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}:`));
    const line = v === '' || v == null ? `${k}:` : `${k}: ${v}`;
    if (i >= 0) lines[i] = line;
    else lines.push(line);
  }
  return `---${eol}${lines.join(eol)}${eol}---` + text.slice(m[0].length);
}

export function removeField(text, key) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) throw new Error('missing frontmatter');
  const lines = m[1].split(/\r?\n/);
  const kept = lines.filter((l) => !l.startsWith(`${key}:`));
  if (kept.length === lines.length) return null;
  const eol = eolOf(m[0]);
  return `---${eol}${kept.join(eol)}${eol}---` + text.slice(m[0].length);
}

const headingIndex = (lines, name) => lines.findIndex((l) => l.trim().toLowerCase() === `## ${name.toLowerCase()}`);

export function sectionLines(text, name) {
  const lines = text.split(/\r?\n/);
  const i = headingIndex(lines, name);
  if (i < 0) return [];
  let j = i + 1;
  while (j < lines.length && !/^##\s/.test(lines[j])) j++;
  return lines.slice(i + 1, j);
}

export const sectionBody = (text, name) => sectionLines(text, name).join('\n').trim();

export function setSection(text, name, body) {
  const eol = eolOf(text);
  const lines = text.split(/\r?\n/);
  const i = headingIndex(lines, name);
  if (i < 0) return `${text.replace(/\s*$/, '')}${eol}${eol}## ${name}${eol}${body}${eol}`;
  let j = i + 1;
  while (j < lines.length && !/^##\s/.test(lines[j])) j++;
  const tail = lines.slice(j);
  return [...lines.slice(0, i + 1), body, ...(tail.length ? ['', ...tail] : [''])].join(eol);
}


export const topicText = (dir) => read(topicFile(dir));
export const topicFm = (dir) => frontmatter(topicText(dir)) || {};

export function writeTopicText(dir, text) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(topicFile(dir), text);
}

export function setTopicFields(dir, fields) {
  writeTopicText(dir, setFields(topicText(dir), fields));
}

export const isPaused = (fm) => String(fm?.paused ?? '').trim() !== '';
export const pauseTopic = (dir, at = new Date().toISOString()) => setTopicFields(dir, { paused: at });
export function resumeTopic(dir) {
  const text = removeField(topicText(dir), 'paused');
  if (text == null) return false;
  writeTopicText(dir, text);
  return true;
}

export function readApprovals(fm) {
  try {
    const a = JSON.parse(fm.approvals || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}


const idParts = (id) => id.slice(1).split('.').map(Number);
export function compareTicketIds(a, b) {
  const x = idParts(a);
  const y = idParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

export function requirementItems(text) {
  const lines = text.split(/\r?\n/);
  const items = [];
  for (const { id, line } of parseRequirements(text)) {
    const parts = [lines[line - 1].replace(/^- /, '')];
    for (let i = line; i < lines.length && /^\s+\S/.test(lines[i]); i++) parts.push(lines[i].trim());
    const before = items.find((x) => x.id === id);
    if (CHANGED.test(lines[line - 1]) && before) before.text = `${before.text}\n${parts.join('\n').replace(/^\S+\s*/, '')}`;
    else items.push({ id, line, text: parts.join('\n') });
  }
  return items;
}

export const splitIds = (v) => String(v ?? '').split(/[\s,]+/).filter((x) => x && x !== '-');

export function parseTicket(id, text) {
  const fm = frontmatter(text) || {};
  const requirements = requirementItems(sectionLines(text, 'Requirements').join('\n'));
  return {
    id,
    file: ticketRel(id),
    fm,
    title: fm.title ?? '',
    task: fm.title ?? '',
    covers: [...new Set(requirements.map((r) => r.id))].join(', '),
    status: fm.status ?? '',
    tier: fm.tier ?? '',
    hard: fm.hard ?? '',
    tdd: fm.tdd ?? '',
    tester: fm.tester ?? '',
    ctx: fm.ctx ?? '',
    budget: fm.budget ?? '',
    depends: splitIds(fm.depends),
    evidence: fm.evidence ?? '',
    requirements,
    plan: sectionBody(text, 'Plan'),
    result: sectionBody(text, 'Result'),
    text,
  };
}

export function planCommitNone(plan) {
  const m = /^\s*-\s*commit:\s*none(?:[ \t]+(.*))?$/im.exec(String(plan ?? ''));
  return m ? (m[1] ?? '').trim() : null;
}

const ticketOf = (dir, name) => parseTicket(name.replace(/\.md$/, ''), read(join(dir, TICKETS_DIR, name)));

export function ticketIds(dir) {
  const root = ticketsDir(dir);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((f) => f.endsWith('.md') && TICKET_ID.test(f.slice(0, -3)))
    .map((f) => f.slice(0, -3))
    .sort(compareTicketIds);
}

export const readTickets = (dir) => ticketIds(dir).map((id) => ticketOf(dir, `${id}.md`));

export function mirrorFiles(dir) {
  return [TOPIC_FILE, HANDOFF_FILE].filter((f) => existsSync(join(dir, f))).concat(ticketIds(dir).map(ticketRel));
}

export function readTicket(dir, id) {
  return TICKET_ID.test(id) && existsSync(ticketFile(dir, id)) ? ticketOf(dir, `${id}.md`) : null;
}

function editTicket(dir, id, fn) {
  const file = ticketFile(dir, id);
  if (!existsSync(file)) throw new Error(`ticket not found: ${id}`);
  writeFileSync(file, fn(readFileSync(file, 'utf8')));
}

export function setTicketFields(dir, id, fields) {
  editTicket(dir, id, (text) => setFields(text, fields));
}

export const setTicketStatus = (dir, id, status) => setTicketFields(dir, id, { status });

export function setTicketSection(dir, id, name, body) {
  editTicket(dir, id, (text) => setSection(text, name, body));
}

export function ticketText({ id, title = '', fields = {}, requirements = '', plan = '', result = '' }) {
  const fm = { status: 'pending', ...fields, id, title };
  const head = TICKET_KEYS.filter((k) => k in fm || !['hard'].includes(k)).map((k) => (fm[k] ? `${k}: ${fm[k]}` : `${k}:`));
  const part = (name, body) => `## ${name}\n${body ? `${body.replace(/\s+$/, '')}\n` : ''}`;
  return `---\n${head.join('\n')}\n---\n\n# ${id} ${title}\n\n${part('Requirements', requirements)}\n${part('Plan', plan)}\n${part('Result', result)}`;
}

export function writeTicket(dir, ticket) {
  if (!TICKET_ID.test(ticket.id)) throw new Error(`bad ticket id: ${ticket.id}`);
  mkdirSync(ticketsDir(dir), { recursive: true });
  writeFileSync(ticketFile(dir, ticket.id), ticketText(ticket));
}

export function nextTicketId(dir) {
  const top = readTickets(dir).reduce((max, t) => Math.max(max, idParts(t.id)[0]), 0);
  return `T${top + 1}`;
}

export function requirementTexts(dir) {
  const map = new Map();
  for (const t of readTickets(dir)) for (const r of t.requirements) if (!map.has(r.id)) map.set(r.id, r.text);
  for (const r of requirementItems(sectionLines(topicText(dir), LOOSE_REQUIREMENTS).join('\n'))) if (!map.has(r.id)) map.set(r.id, r.text);
  return map;
}
