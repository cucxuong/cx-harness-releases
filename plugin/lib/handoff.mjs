import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { append } from './ledger.mjs';
import { HANDOFF_FILE, readTickets } from './topic.mjs';

const kind = (s) => String(s ?? '').toLowerCase().split(/[\s:(]/)[0] || 'pending';
const WAITING = new Set(['done', 'deferred', 'abandoned', 'skipped', 'blocked', 'running']);

export function writeHandoff(dir, { state, next, open, auto = false, now = new Date().toISOString() }) {
  writeFileSync(join(dir, HANDOFF_FILE),
    `# Handoff\n\nUpdated: ${now}\n\n## State\n${state}\n\n## Next\n${next}\n\n## Open with user\n${open ?? 'none'}\n`);
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  return append(join(dir, 'ledger.jsonl'), {
    type: 'checkpoint', state, next, ...(open ? { open } : {}), ...(auto ? { auto: true } : {}), ...(session ? { session } : {}),
  });
}

function openWithUser(dir) {
  const file = join(dir, HANDOFF_FILE);
  if (!existsSync(file)) return undefined;
  const m = /## Open with user\n([\s\S]*)$/.exec(readFileSync(file, 'utf8'));
  const text = m?.[1].trim();
  return text && text !== 'none' ? text : undefined;
}

export function handoffOf(rows) {
  const done = new Set(rows.filter((r) => kind(r.status) === 'done').map((r) => r.id));
  const running = rows.filter((r) => kind(r.status) === 'running').map((r) => r.id);
  const blocked = rows.filter((r) => kind(r.status) === 'blocked').map((r) => r.id);
  const ready = rows.filter((r) => !WAITING.has(kind(r.status)) && (r.depends ?? []).every((d) => done.has(d))).map((r) => r.id);
  const state = [
    `${done.size}/${rows.length} done`,
    ...(running.length ? [`running: ${running.join(', ')}`] : []),
    ...(blocked.length ? [`blocked: ${blocked.join(', ')}`] : []),
  ].join('; ');
  const next = done.size === rows.length && rows.length
    ? 'every task done: close (cx-state resume, then its close steps)'
    : [ready.length ? `ready: ${ready.join(', ')}` : '', running.length ? `wait for ${running.join(', ')}` : '']
      .filter(Boolean).join('; ') || 'cx-state resume';
  return { state, next };
}

function lastCheckpoint(dir) {
  const file = join(dir, 'ledger.jsonl');
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"checkpoint"')) continue;
    try {
      const e = JSON.parse(lines[i]);
      if (e.type === 'checkpoint') return e;
    } catch { }
  }
  return null;
}

export function autoHandoff(dir) {
  const { state, next } = handoffOf(readTickets(dir));
  const open = openWithUser(dir);
  const last = lastCheckpoint(dir);
  if (last && last.state === state && last.next === next && (last.open ?? undefined) === open && existsSync(join(dir, HANDOFF_FILE))) {
    return { ...last, unchanged: true };
  }
  return writeHandoff(dir, { state, next, open, auto: true });
}
