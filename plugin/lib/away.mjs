import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { append } from './ledger.mjs';
import { notify } from './notify.mjs';
import { cxHome } from './paths.mjs';
import { readSession } from './project.mjs';
import { scrub } from './scrub.mjs';
import { updateSession } from './session.mjs';

export const NOT_WAITED = { timeout: 'not waited for (away)', nowait: 'not waited for (said not to wait)' };

export const MACHINE_AWAY_MS = 12 * 3_600_000;

export const machineAwayFile = (home = cxHome()) => join(home, 'state', 'away-machine.json');

export function readMachineAway(home = cxHome(), { drop = false, now = Date.now() } = {}) {
  const file = machineAwayFile(home);
  let rec;
  try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  const since = Date.parse(rec?.since);
  if (typeof rec?.since !== 'string' || !Number.isFinite(since)) return null;
  const expiresAt = typeof rec.expiresAt === 'string' && Number.isFinite(Date.parse(rec.expiresAt))
    ? rec.expiresAt : new Date(since + MACHINE_AWAY_MS).toISOString();
  if (Date.parse(expiresAt) > now) return { since: rec.since, expiresAt };
  if (drop) rmSync(file, { force: true });
  return null;
}

export function setMachineAway(on, home = cxHome(), now = Date.now()) {
  const file = machineAwayFile(home);
  if (!on) {
    rmSync(file, { force: true });
    return null;
  }
  const rec = { since: new Date(now).toISOString(), expiresAt: new Date(now + MACHINE_AWAY_MS).toISOString() };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec) + '\n');
  renameSync(tmp, file);
  return rec;
}

function machineAwayFor(s) {
  const m = readMachineAway();
  if (!m) return null;
  const last = Date.parse(s?.lastUserAt ?? '');
  return Number.isFinite(last) && last > Date.parse(m.since) ? null : m.since;
}

export function awayState(sessionId) {
  let s = null;
  try { s = sessionId ? readSession(sessionId) : null; } catch { s = null; }
  return { away: s?.away ?? (sessionId ? machineAwayFor(s) : null), nowait: s?.nowait ?? null };
}

export const unattended = (st) => Boolean(st?.away || st?.nowait);

const ACTIONS = {
  on: (now) => ({ away: now }),
  off: () => ({ away: null }),
  nowait: (now) => ({ nowait: now }),
  clear: () => ({ away: null, nowait: null }),
};
export const AWAY_ACTIONS = Object.keys(ACTIONS);

export function setAway(sessionId, action, now = new Date().toISOString()) {
  if (!ACTIONS[action]) throw new Error(`away: unknown action ${action} (${AWAY_ACTIONS.join('|')})`);
  const next = updateSession(sessionId, ACTIONS[action](now));
  return { away: next.away ?? null, nowait: next.nowait ?? null };
}

export function byUserRefused(sessionId = process.env.CLAUDE_CODE_SESSION_ID) {
  const st = awayState(sessionId);
  return st.away ? `the user is away (since ${st.away}): --by user needs their own answer, given after they came back` : null;
}

export function awayLine(st) {
  if (st?.away) return 'User away: do not ask; take the recommended option, record it --by timeout.';
  if (st?.nowait) return 'No-wait session: do not ask; take the recommended option, record it --by nowait.';
  return '';
}

export function permissionDenied(st) {
  const who = st.away ? `The user is away (since ${st.away}; no answer came in time)` : `The user said not to wait (${st.nowait})`;
  return `${who}, so this permission request is not shown and the action is denied. Do not retry it. Skip this action, `
    + 'go on with the rest of the work, and list it for the user at the end with what it would have done.';
}

function shortInput(tool, input) {
  const raw = typeof input?.command === 'string' ? input.command : typeof input?.url === 'string' ? input.url : JSON.stringify(input ?? {});
  return scrub(String(raw).replace(/\s+/g, ' ').trim().slice(0, 200)).text;
}

export function recordDenied(sessionId, tool, input, by = 'permission') {
  try {
    let topic = null;
    try { topic = sessionId ? readSession(sessionId)?.spec ?? null : null; } catch { topic = null; }
    const file = topic && existsSync(topic) ? join(topic, 'ledger.jsonl') : join(cxHome(), 'ledger', 'away.jsonl');
    append(file, { type: 'away.denied', session: sessionId ?? null, by, tool: String(tool ?? ''), input: shortInput(tool, input) });
  } catch {}
}

export function notifyWaiting(specDir, key, detail, deps = {}) {
  try {
    const file = join(specDir, 'ledger.jsonl');
    const told = existsSync(file) && readFileSync(file, 'utf8').split('\n').some((l) => {
      try { const e = JSON.parse(l); return e.type === 'user.waits' && e.key === key; } catch { return false; }
    });
    if (told) return false;
    append(file, { type: 'user.waits', spec: basename(specDir), key, detail });
    notify('topic.waits_user', { title: `CX: ${basename(specDir)} waits for you`, body: detail, workspace: dirname(dirname(specDir)), spec: specDir }, deps);
    return true;
  } catch { return false; }
}

export function questionDenied(st) {
  const who = st.away ? `The user is away (since ${st.away}; no answer came in time)` : `The user said not to wait (${st.nowait})`;
  const by = st.away ? 'timeout' : 'nowait';
  return `${who}, so this question is not shown. Do not ask again. Take the recommended option of each question (the option marked "(Recommended)", else the first), `
    + `record approvals and steps with --by ${by}, and go on to the goal of the topic. At the end, list for the user what was decided without them.`;
}
