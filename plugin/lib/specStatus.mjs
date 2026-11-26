import { join } from 'node:path';
import { statusKind } from './progress.mjs';
import { append } from './ledger.mjs';
import { isTopicDir, readTickets, setTopicFields, topicFm } from './topic.mjs';

const CLOSED = new Set(['done', 'deferred', 'abandoned', 'skipped']);
const RAISE = new Set(['approved', 'planned', 'in-progress', 'running', 'implementing']);

export function awaitsMerge(fm, statuses) {
  return !!String(fm?.branch ?? '').trim() && statuses.some((s) => statusKind(s) === 'done');
}

export function mergeWait(events) {
  const i = events.findLastIndex((e) => e?.type === 'git.merge.wait');
  if (i < 0 || events.slice(i + 1).some((e) => e?.type === 'git.merge' || e?.type === 'spec.merged')) return null;
  return typeof events[i].kind === 'string' ? events[i].kind : null;
}

export const canRaiseToDone = (status) => RAISE.has(status);

export function ticketsClosed(specDir) {
  const tickets = readTickets(specDir);
  return tickets.length > 0 && tickets.every((t) => CLOSED.has(statusKind(t.status)));
}

export function syncSpecStatus(specDir, { merged = false } = {}) {
  if (!isTopicDir(specDir)) return null;
  const fm = topicFm(specDir);
  if (!RAISE.has(fm.status)) return null;
  const tickets = readTickets(specDir);
  if (!tickets.length || !tickets.every((t) => CLOSED.has(statusKind(t.status)))) return null;
  if (!merged && awaitsMerge(fm, tickets.map((t) => t.status))) return null;
  setTopicFields(specDir, { status: 'done', ...(fm.reopened ? { reopened: '' } : {}) });
  append(join(specDir, 'ledger.jsonl'), { type: 'spec.done', from: fm.status, tasks: tickets.length, ...(merged ? { at: 'merge' } : {}) });
  return 'done';
}
