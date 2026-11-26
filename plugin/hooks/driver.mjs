import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../lib/env.mjs';
import { append } from '../lib/ledger.mjs';
import { logHookError, readSession, readStdinJson, updateSession } from '../lib/session.mjs';
import { specInfo } from '../bin/cx-state.mjs';

const STALL = 3;
const CAP = 7;

export function readEvents(ledger) {
  if (!existsSync(ledger)) return [];
  const out = [];
  for (const l of readFileSync(ledger, 'utf8').split('\n')) {
    if (!l) continue;
    try { out.push(JSON.parse(l)); } catch { }
  }
  return out;
}

export function pendingDecisions(events) {
  const open = new Map();
  for (const e of events) {
    if (e.type === 'decision.pending') open.set(e.ref, e);
    else if (e.type === 'decision.resolved') open.delete(e.ref);
  }
  return [...open.values()];
}

const ENDS = new Set(['task.end', 'task.done', 'task.failed', 'task.stopped', 'task.stopped.cleaned']);

const OWN_MAX_MIN = 120;

export function ownRunning(events, session, maxMin = OWN_MAX_MIN, now = Date.now()) {
  const max = Number(maxMin) > 0 ? Number(maxMin) : OWN_MAX_MIN;
  const open = new Set();
  for (const e of events) {
    if (e.type === 'task.start') {
      const age = now - Date.parse(e.ts);
      if (e.session === session && e.kind !== 'inline' && age <= max * 60_000) open.add(e.task);
      else open.delete(e.task);
    } else if (ENDS.has(e.type)) open.delete(e.task);
  }
  return [...open];
}

function contextAsk(tokens, env) {
  const n = Number(tokens);
  if (!Number.isFinite(n)) return '';
  if (n > Number(env.CX_CTX_HARD)) return ` Context ${n} tokens is above hard limit: run cx-state checkpoint, then compact, before continuing.`;
  if (n > Number(env.CX_CTX_SOFT)) return ` Context ${n} tokens is above soft limit: run cx-state checkpoint before continuing.`;
  return '';
}

async function notify(title, body, spec) {
  try {
    const m = await import('../lib/notify.mjs');
    m.notify('driver.stalled', { title, body, workspace: spec });
  } catch { }
}

export async function drive(input) {
  const id = input.session_id;
  const sess = id ? readSession(id) : null;
  if (!sess?.spec || !existsSync(sess.spec)) return null;
  const env = loadEnv({ cwd: input.cwd, sessionId: id }).values;
  if (env.CX_AUTOPILOT === 'off') return null;

  const ledger = join(sess.spec, 'ledger.jsonl');
  const events = readEvents(ledger);
  if (pendingDecisions(events).length) return null;
  if (ownRunning(events, id, env.CX_OWN_RUNNING_MAX_MIN).length) return null;
  const info = specInfo(sess.spec);
  if (info.rows.some((r) => /^running\b/i.test(r.status))) return null;
  const next = info.rows.find((r) => r.id === info.next);
  if (!next) return null;

  const lastId = events.at(-1)?.id ?? null;
  const prev = sess.stops ?? {};
  let count = prev.lastEventId === lastId ? (prev.count ?? 0) + 1 : 1;
  let chain = input.stop_hook_active ? (prev.chain ?? 0) : 0;

  if (count >= STALL) {
    let last = lastId;
    if (count === STALL) {
      last = append(ledger, { type: 'driver.stalled', task: next.id, stops: count }).id;
      await notify('cx autopilot stalled', `${count} stops without progress at ${next.id}`, sess.spec);
    }
    updateSession(id, { stops: { count, chain, lastEventId: last } });
    return null;
  }
  if (input.stop_hook_active && chain >= CAP) {
    const ev = append(ledger, { type: 'driver.cap', task: next.id, continuations: chain }).id;
    updateSession(id, { stops: { count, chain: 0, lastEventId: ev } });
    return null;
  }
  updateSession(id, { stops: { count, chain: chain + 1, lastEventId: lastId } });
  const reason = `cx autopilot: continue with ${next.id} (${next.task})${contextAsk(sess.context?.tokens, env)}`;
  return { decision: 'block', reason };
}

async function main() {
  try {
    const res = await drive(await readStdinJson());
    if (res) process.stdout.write(JSON.stringify(res));
  } catch (err) {
    logHookError('driver', err);
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) await main();
