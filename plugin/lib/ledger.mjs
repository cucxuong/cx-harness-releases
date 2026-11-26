import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { readTicket, setTicketStatus } from './topic.mjs';

export function append(file, event) {
  mkdirSync(dirname(file), { recursive: true });
  const rec = { ts: new Date().toISOString(), id: randomUUID(), ...event };
  appendFileSync(file, JSON.stringify(rec) + '\n');
  return rec;
}

export function tail(file, n) {
  if (!existsSync(file) || n <= 0) return [];
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return lines.slice(-n).map((l) => JSON.parse(l));
}

export function setTaskStatus(specDir, taskId, status, { evidence } = {}) {
  const evFile = join(specDir, 'evidence', `${taskId}.md`);
  if (evidence != null) {
    mkdirSync(dirname(evFile), { recursive: true });
    writeFileSync(evFile, String(evidence));
  }
  if (status === 'done' && !existsSync(evFile)) {
    throw new Error(`cannot mark ${taskId} done: missing evidence/${taskId}.md`);
  }
  if (!readTicket(specDir, taskId)) throw new Error(`task ${taskId} not found in ${basename(specDir)}`);
  setTicketStatus(specDir, taskId, status);
}
