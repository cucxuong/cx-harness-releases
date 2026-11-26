import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { mirrorSpec } from './mirror.mjs';
import { cxHome, samePath } from './paths.mjs';
import { readTickets, topicDirs, topicFm, topicText, topicsRoot } from './topic.mjs';
import { mergeWait } from './specStatus.mjs';
import { costUnits } from './usage.mjs';

export const BOARD_FILE = 'board.json';
export const boardFile = (ws) => join(ws, BOARD_FILE);

export function readEvents(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { }
  }
  return out;
}

function attached() {
  const dir = join(cxHome(), 'state', 'sessions');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const spec = JSON.parse(readFileSync(join(dir, f), 'utf8'))?.spec;
      if (typeof spec === 'string' && spec) out.push({ id: f.slice(0, -5), spec, mtime: statSync(join(dir, f)).mtimeMs });
    } catch { }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

export function ledgerFacts(events) {
  const batchSize = {};
  for (const e of events) if (e.type === 'task.end' && e.batch != null) batchSize[e.batch] = (batchSize[e.batch] ?? 0) + 1;
  const facts = new Map();
  const of = (id) => {
    if (!facts.has(id)) facts.set(id, { started: null, ended: null, tokens: 0, cost: 0 });
    return facts.get(id);
  };
  for (const e of events) {
    if (!e.task) continue;
    if (e.type === 'task.start') of(e.task).started ??= e.ts ?? null;
    if (e.type !== 'task.end') continue;
    const f = of(e.task);
    f.ended = e.ts ?? f.ended;
    const share = e.batch != null && e.batch_tokens != null ? 1 / (batchSize[e.batch] || 1) : 1;
    f.tokens += Math.round(Number(e.batch_tokens ?? e.tokens ?? 0) * share) || 0;
    if (e.usage) f.cost += costUnits(e.usage) * share;
  }
  return facts;
}

const heading = (text) => /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? '';

export function buildBoard(ws, { now = new Date() } = {}) {
  const sessions = attached();
  const topics = topicDirs(ws).map((dir) => {
    const fm = topicFm(dir);
    const events = readEvents(join(dir, 'ledger.jsonl'));
    const facts = ledgerFacts(events);
    const waits = mergeWait(events);
    const owner = sessions.find((s) => samePath(s.spec, dir) || basename(s.spec) === basename(dir));
    return {
      id: basename(dir),
      title: fm.title || heading(topicText(dir)),
      status: fm.status || null,
      level: fm.level || null,
      branch: fm.branch || null,
      owner: owner?.id ?? null,
      ...(fm.archived ? { archived: fm.archived } : {}),
      ...(fm.reopened ? { reopened: fm.reopened } : {}),
      ...(waits ? { merge_wait: waits } : {}),
      tickets: readTickets(dir).map((t) => {
        const f = facts.get(t.id);
        return {
          id: t.id, title: t.title, status: t.status || 'pending', tier: t.tier || null, depends: t.depends,
          started: f?.started ?? null, ended: f?.ended ?? null, tokens: f?.tokens ?? 0, cost: Math.round((f?.cost ?? 0) * 100) / 100,
        };
      }),
    };
  });
  return { version: 1, generated: now.toISOString(), topics };
}

export function writeBoard(ws) {
  try {
    const file = boardFile(ws);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(buildBoard(ws), null, 1) + '\n');
    renameSync(tmp, file);
  } catch (e) {
    process.stderr.write(`warning: board not written: ${e.message}\n`);
  }
}

export function publishTopic(dir) {
  mirrorSpec(dir);
  const project = dirname(dirname(resolve(dir)));
  if (samePath(topicsRoot(project), dirname(resolve(dir)))) writeBoard(project);
}
