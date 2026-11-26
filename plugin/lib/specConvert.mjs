import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { unmirrorSpec } from './mirror.mjs';
import { cxHome, isInside, normPath } from './paths.mjs';
import {
  LOOSE_REQUIREMENTS, TICKET_ID, TICKET_KEYS, compareTicketIds, isTopicDir, readTickets, ticketFile, ticketsDir, topicDirs, topicFile, topicText, topicsRoot,
  writeTopicText,
} from './topic.mjs';

const RENAMED = { workspace: 'project', projects: 'folders' };
const lines = (t) => String(t ?? '').split(/\r?\n/);
const isReq = (l) => /^- (R\d+\.\d+)(?=\s|$)/.exec(l)?.[1] ?? null;
const cellsOf = (l) => l.split('|').slice(1, -1).map((c) => c.trim());

function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text ?? '');
  return m ? { fm: m[1].split(/\r?\n/), body: text.slice(m[0].length) } : { fm: [], body: text ?? '' };
}
const keyOf = (l) => /^([\w-]+):/.exec(l)?.[1] ?? null;

function sections(body) {
  const out = [{ heading: null, lines: [] }];
  for (const l of lines(body)) {
    if (/^##\s/.test(l)) out.push({ heading: l, lines: [] });
    else out.at(-1).lines.push(l);
  }
  return out;
}
const nameOf = (heading) => (heading ?? '').replace(/^##\s+/, '').trim();
const trimBlank = (ls) => {
  const a = [...ls];
  while (a.length && !a[0].trim()) a.shift();
  while (a.length && !a.at(-1).trim()) a.pop();
  return a;
};

function takeRequirements(ls, reqs) {
  const rest = [];
  for (let i = 0; i < ls.length; i++) {
    const id = isReq(ls[i]);
    if (!id) { rest.push(ls[i]); continue; }
    const item = [ls[i]];
    while (i + 1 < ls.length && /^\s+\S/.test(ls[i + 1])) item.push(ls[++i]);
    if (!reqs.has(id)) reqs.set(id, []);
    reqs.get(id).push(...item);
  }
  return rest;
}

function coversIds(cell) {
  const ids = [];
  for (const tok of String(cell ?? '').split(/[\s,]+/).filter(Boolean)) {
    const r = /^R(\d+)\.(\d+)-R(\d+)\.(\d+)$/.exec(tok);
    if (r && r[1] === r[3]) for (let k = +r[2]; k <= +r[4]; k++) ids.push(`R${r[1]}.${k}`);
    else if (/^R\d+\.\d+$/.test(tok)) ids.push(tok);
  }
  return ids;
}

const demote = (l) => (/^#{1,5}\s/.test(l) ? `#${l}` : l);
const frontValue = (v) => String(v ?? '').replace(/\r?\n/g, ' ').trim();

export function convertSpec(files, id) {
  const names = Object.keys(files).sort();
  const specNames = ['index.spec.md', ...names.filter((n) => n.endsWith('.spec.md') && n !== 'index.spec.md')].filter((n) => n in files);
  const planNames = ['index.plan.md', ...names.filter((n) => n.endsWith('.plan.md') && n !== 'index.plan.md')].filter((n) => n in files);
  const consumed = new Set();
  const use = (file, text) => consumed.add(`${file}\n${text}`);

  const spec = splitFrontmatter(files['index.spec.md']);
  const plan = splitFrontmatter(files['index.plan.md']);
  for (const l of spec.fm) use('index.spec.md', l);
  for (const l of plan.fm) use('index.plan.md', l);
  const fm = spec.fm.filter((l) => l.trim());
  const have = new Set(fm.map(keyOf).filter(Boolean));
  for (const l of plan.fm) if (keyOf(l) && keyOf(l) !== 'spec' && !have.has(keyOf(l))) fm.push(l);
  if (!fm.some((l) => keyOf(l) === 'id')) fm.unshift(`id: ${id}`);
  if (plan.fm.some((l) => /^status:\s*approved\s*$/.test(l))) {
    const i = fm.findIndex((l) => keyOf(l) === 'approvals');
    let list = [];
    try { list = JSON.parse(i < 0 ? '[]' : fm[i].replace(/^approvals:\s*/, '') || '[]'); } catch { }
    if (!Array.isArray(list)) list = [];
    if (!list.some((a) => a?.what === 'plan')) {
      const day = /^created:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(fm.find((l) => keyOf(l) === 'created') ?? '')?.[1];
      const line = `approvals: ${JSON.stringify([...list, { what: 'plan', by: 'plan-status', at: day ? `${day}T00:00:00.000Z` : '' }])}`;
      if (i < 0) fm.push(line);
      else fm[i] = line;
    }
  }
  const head = fm.map((l) => (RENAMED[keyOf(l)] ? l.replace(/^[\w-]+:/, `${RENAMED[keyOf(l)]}:`) : l));

  const reqs = new Map();
  const topic = [];
  const specTitles = new Map();
  for (const s of sections(spec.body)) {
    const name = nameOf(s.heading).toLowerCase();
    if (name === 'requirements') {
      use('index.spec.md', s.heading);
      const rest = trimBlank(takeRequirements(s.lines, reqs));
      if (rest.length) topic.push('## Requirement notes', ...rest, '');
      continue;
    }
    if (name === 'sections') {
      use('index.spec.md', s.heading);
      for (const l of s.lines) use('index.spec.md', l);
      continue;
    }
    if (s.heading) topic.push(s.heading);
    topic.push(...takeRequirements(s.lines, reqs));
  }
  const appendix = [];
  for (const n of specNames.filter((x) => x !== 'index.spec.md')) {
    const body = splitFrontmatter(files[n]).body;
    const rest = takeRequirements(lines(body), reqs).filter((l) => {
      if (/^##\s+requirements\s*$/i.test(l)) { use(n, l); return false; }
      return true;
    });
    const title = rest.find((l) => /^#\s/.test(l));
    const num = Number(/^(\d+)-/.exec(n)?.[1]);
    if (title) specTitles.set(num, title.replace(/^#\s+/, '').trim());
    const kept = trimBlank(rest.filter((l) => l !== title));
    if (title) use(n, title);
    appendix.push(`## Section ${n.replace(/\.spec\.md$/, '')}${title ? `: ${title.replace(/^#\s+/, '').trim()}` : ''}`, ...kept.map(demote), '');
  }

  const rows = [];
  const blocks = new Map();
  const planTopic = [];
  for (const n of planNames) {
    const body = n === 'index.plan.md' ? plan.body : splitFrontmatter(files[n]).body;
    const notes = [];
    for (const s of sections(body)) {
      const name = nameOf(s.heading);
      const block = /^(T\d+(?:\.\d+)?)\b\s*(.*)$/.exec(name);
      if (block && TICKET_ID.test(block[1])) {
        use(n, s.heading);
        blocks.set(block[1], { title: block[2].trim(), lines: trimBlank(s.lines) });
        continue;
      }
      let cols = null;
      const rest = [];
      for (const l of s.lines) {
        if (!l.startsWith('|')) { cols = null; rest.push(l); continue; }
        const cells = cellsOf(l);
        if (/^ID$/i.test(cells[0])) { cols = cells.map((c) => c.toLowerCase()); use(n, l); continue; }
        if (cols && /^:?-{3,}:?$/.test(cells[0])) { use(n, l); continue; }
        if (cols && TICKET_ID.test(cells[0])) {
          use(n, l);
          const cell = Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
          rows.push({ id: cells[0], cells: { ...cell, status: cells.at(-1) ?? '' } });
          continue;
        }
        rest.push(l);
      }
      const lower = name.toLowerCase();
      if (s.heading === null) {
        for (const l of rest) (/^#\s/.test(l) ? use(n, l) : notes.push(l));
        continue;
      }
      if (lower === 'tasks' || lower === 'sections') {
        use(n, s.heading);
        const kept = trimBlank(lower === 'sections' ? rest.filter((l) => { if (l.startsWith('|')) { use(n, l); return false; } return true; }) : rest);
        if (kept.length) notes.push(...kept, '');
        continue;
      }
      if (n === 'index.plan.md') planTopic.push(s.heading, ...rest);
      else notes.push(demote(s.heading), ...rest.map(demote));
    }
    const kept = trimBlank(notes);
    if (kept.length) appendix.push(`## Plan notes ${n.replace(/\.plan\.md$/, '')}`, ...kept, '');
  }

  const tickets = [];
  const held = new Set();
  const reqText = (ids) => ids.flatMap((r) => { if (!reqs.has(r)) return []; held.add(r); return reqs.get(r); }).join('\n');
  const front = (pairs) => pairs.map(([k, v]) => (frontValue(v) ? `${k}: ${frontValue(v)}` : `${k}:`));
  const ticket = (tid, title, pairs, requirementText, planLines) => ({
    id: tid,
    text: [
      '---', ...front(pairs), '---', '', `# ${tid} ${title}`.trimEnd(), '', '## Requirements',
      ...(requirementText ? [requirementText] : []), '', '## Plan', ...planLines, '', '## Result', '',
    ].join('\n'),
  });
  if (rows.length || blocks.size) {
    const seen = new Set();
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const c = r.cells;
      const known = {
        id: r.id, title: c.task ?? blocks.get(r.id)?.title ?? '', status: c.status, tier: c.tier, hard: c.hard, tdd: c.tdd,
        ctx: c.ctx, budget: c.budget, depends: c.depends, evidence: c.evidence,
      };
      const pairs = TICKET_KEYS.filter((k) => k !== 'hard' || 'hard' in c).map((k) => [k, known[k]]);
      const std = new Set(['id', 'task', 'covers', 'status', ...TICKET_KEYS]);
      const lastCol = Object.keys(c).filter((k) => k !== 'status').at(-1);
      for (const [k, v] of Object.entries(c)) if (!std.has(k) && k !== lastCol && k) pairs.push([k.replace(/[^\w-]+/g, '_'), v]);
      tickets.push(ticket(r.id, known.title, pairs, reqText(coversIds(c.covers)), blocks.get(r.id)?.lines ?? []));
    }
    for (const [bid, b] of blocks) {
      if (!seen.has(bid)) {
        tickets.push(ticket(bid, b.title, TICKET_KEYS.filter((k) => k !== 'hard').map((k) => [k, { id: bid, title: b.title, status: 'pending' }[k]]), '', b.lines));
      }
    }
  } else {
    const groups = new Map();
    for (const rid of reqs.keys()) {
      const n = Number(/^R(\d+)\./.exec(rid)[1]);
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push(rid);
    }
    const title = lines(spec.body).find((l) => /^#\s/.test(l))?.replace(/^#\s+/, '').trim() ?? '';
    const specStatus = /^status:\s*(\S+)/m.exec(head.join('\n'))?.[1] ?? '';
    const status = ['done', 'abandoned'].includes(specStatus) ? specStatus : 'pending';
    for (const [n, ids] of [...groups].sort((a, b) => a[0] - b[0])) {
      const tid = `T${n}`;
      tickets.push(ticket(tid, specTitles.get(n) ?? title, TICKET_KEYS.filter((k) => k !== 'hard').map((k) => [k, { id: tid, title: specTitles.get(n) ?? title, status }[k]]), reqText(ids), []));
    }
  }
  tickets.sort((a, b) => compareTicketIds(a.id, b.id));

  const loose = [...reqs.keys()].filter((r) => !held.has(r));
  const body = [
    ...trimBlank(topic), '',
    ...(planTopic.length ? [...trimBlank(planTopic), ''] : []),
    ...(loose.length ? [`## ${LOOSE_REQUIREMENTS}`, ...loose.flatMap((r) => reqs.get(r)), ''] : []),
    ...trimBlank(appendix),
  ];
  const topicText = `---\n${head.join('\n')}\n---\n\n${trimBlank(body).join('\n')}\n`;

  const norm = (l) => l.replace(/^#+\s+/, '').trim();
  const out = new Set();
  for (const t of [topicText, ...tickets.map((t) => t.text)]) for (const l of lines(t)) out.add(norm(l));
  const lost = [];
  for (const n of [...specNames, ...planNames]) {
    lines(files[n]).forEach((l, i) => {
      if (!l.trim() || l.trim() === '---' || consumed.has(`${n}\n${l}`) || out.has(norm(l))) return;
      lost.push({ file: n, line: i + 1, text: l });
    });
  }
  return { topic: topicText, tickets, lost };
}


const OLD_DIR = 'specs';
const SOURCE = /\.(spec|plan)\.md$/;

export function specFolders(ws) {
  const root = join(ws, OLD_DIR);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = join(root, d.name);
      return { id: d.name, dir, sources: readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && SOURCE.test(e.name)).map((e) => e.name).sort() };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const sourceFiles = (ws) => specFolders(ws).flatMap((s) => s.sources.map((f) => `${OLD_DIR}/${s.id}/${f}`));

export function planWorkspace(ws) {
  return specFolders(ws).map((s) => {
    if (isTopicDir(s.dir) || !s.sources.length) return { ...s, converted: true, topic: null, tickets: [], lost: [] };
    const files = Object.fromEntries(s.sources.map((f) => [f, readFileSync(join(s.dir, f), 'utf8')]));
    return { ...s, converted: false, ...convertSpec(files, s.id) };
  });
}

function movePointers(from, to) {
  const dir = join(cxHome(), 'state', 'sessions');
  if (!existsSync(dir)) return 0;
  const moved = (p) => (typeof p === 'string' && isInside(p, from) ? normPath(join(to, normPath(p).slice(normPath(from).length))) : null);
  let n = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const file = join(dir, f);
    let j;
    try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    const spec = moved(j?.spec);
    const due = moved(j?.compact_due?.spec);
    if (!spec && !due) continue;
    if (spec) j.spec = spec;
    if (due) j.compact_due.spec = due;
    writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
    n++;
  }
  return n;
}

export function convertWorkspace(ws, plan = planWorkspace(ws)) {
  const bad = plan.filter((s) => s.lost.length);
  if (bad.length) {
    throw new Error(`conversion would lose text, nothing changed: ${bad.map((s) => `${s.id} (${s.lost.length} lines, first ${s.lost[0].file}:${s.lost[0].line})`).join('; ')}`);
  }
  const old = join(ws, OLD_DIR);
  const root = topicsRoot(ws);
  const clash = existsSync(old) ? readdirSync(old).filter((n) => existsSync(join(root, n))) : [];
  if (clash.length) throw new Error(`already in ${root}, nothing changed: ${clash.join(', ')}`);
  for (const s of plan) {
    if (!s.converted) {
      mkdirSync(ticketsDir(s.dir), { recursive: true });
      for (const t of s.tickets) writeFileSync(ticketFile(s.dir, t.id), t.text);
      writeTopicText(s.dir, s.topic);
    }
    for (const f of s.sources) rmSync(join(s.dir, f), { force: true });
  }
  if (!existsSync(old)) return { topics: [], pointers: 0 };
  mkdirSync(root, { recursive: true });
  for (const n of readdirSync(old)) renameSync(join(old, n), join(root, n));
  rmdirSync(old);
  return { topics: plan.map((s) => ({ id: s.id, tickets: s.tickets.length })), pointers: movePointers(old, root) };
}

export function planRestore(ws, backupFiles) {
  const ids = [];
  const changed = [];
  for (const s of planWorkspace(backupFiles)) {
    const dir = join(topicsRoot(ws), s.id);
    if (s.converted || !isTopicDir(dir)) continue;
    ids.push(s.id);
    const now = readTickets(dir);
    const same = topicText(dir) === s.topic && now.length === s.tickets.length && s.tickets.every((t) => now.find((x) => x.id === t.id)?.text === t.text);
    if (!same) changed.push(s.id);
  }
  const kept = topicDirs(ws).map((d) => basename(d)).filter((id) => !ids.includes(id));
  return { ids, changed, kept };
}

export function restoreWorkspace(ws, ids) {
  const old = join(ws, OLD_DIR);
  const root = topicsRoot(ws);
  if (!existsSync(root)) return { restored: [], pointers: 0 };
  let pointers = 0;
  const back = (name) => {
    const from = join(root, name);
    const to = join(old, name);
    if (!statSync(from).isDirectory()) { if (!existsSync(to)) renameSync(from, to); return; }
    mkdirSync(to, { recursive: true });
    for (const n of readdirSync(from)) renameSync(join(from, n), join(to, n));
    rmdirSync(from);
    pointers += movePointers(from, to);
  };
  mkdirSync(old, { recursive: true });
  for (const id of ids) {
    const dir = join(root, id);
    unmirrorSpec(dir);
    rmSync(topicFile(dir), { force: true });
    rmSync(ticketsDir(dir), { recursive: true, force: true });
    back(id);
  }
  for (const n of readdirSync(root)) if (!isTopicDir(join(root, n))) back(n);
  if (!readdirSync(root).length) rmdirSync(root);
  return { restored: ids, pointers };
}
