import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const LOCK_ENV = 'CX_FULL_LOCK_TOKEN';
export const STALE_MS = 3 * 60 * 60 * 1000;
const POLL_MS = 2000;
const LOG_EVERY_MS = 60 * 1000;

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
};

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readHolder(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

const ageMs = (dir, now) => {
  try {
    return now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
};

const describe = (h) =>
  h ? `${h.owner} (pid ${h.pid}, ${h.command}, since ${h.since}${h.acquired ? `, acquired ${h.acquired}` : ''})` : 'unknown holder';

function takeOver(dir, stale) {
  const again = readHolder(dir);
  if (!again || again.token !== stale.token) return;
  const away = `${dir}.stale-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    renameSync(dir, away);
  } catch {
    return;
  }
  const moved = readHolder(away);
  if (moved && moved.token !== stale.token) {
    try {
      renameSync(away, dir);
    } catch {
      rmSync(away, { recursive: true, force: true });
    }
    return;
  }
  rmSync(away, { recursive: true, force: true });
}

export async function waitRunLockFree(owner, opts = {}) {
  const env = opts.env ?? process.env;
  const dir = opts.dir ?? env.CX_FULL_LOCK_DIR ?? join(tmpdir(), 'cx-full-lock');
  const now = opts.now ?? Date.now;
  const alive = opts.alive ?? isAlive;
  const sleep = opts.sleep ?? realSleep;
  const log = opts.log ?? ((line) => process.stderr.write(`${line}\n`));
  const waitMin = Number(opts.waitMin ?? env.CX_TICKET_LOCK_WAIT_MIN ?? 5);
  const waitMs = (Number.isFinite(waitMin) ? waitMin : 5) * 60 * 1000;
  const inherited = env[LOCK_ENV];
  const start = now();
  let nextLog = start;
  let waited = false;
  let holder = null;
  for (;;) {
    try {
      statSync(dir);
    } catch {
      break;
    }
    holder = readHolder(dir);
    if (inherited && holder && holder.token === inherited) break;
    if (ageMs(dir, now) > STALE_MS || (holder && typeof holder.pid === 'number' && !alive(holder.pid))) break;
    if (now() - start >= waitMs) {
      const waitedMs = now() - start;
      log(`cx full-run lock: ${owner} gave up after ${Math.round(waitedMs / 1000)} s waiting for ${describe(holder)}`);
      return { waitedMs, gaveUp: true, holder };
    }
    if (now() >= nextLog) {
      waited = true;
      log(`cx full-run lock: ${owner} waiting for ${describe(holder)}`);
      nextLog = now() + LOG_EVERY_MS;
    }
    await sleep(POLL_MS);
  }
  const waitedMs = waited ? now() - start : 0;
  if (waited) log(`cx full-run lock: ${owner} waited ${Math.round(waitedMs / 1000)} s, lock is free`);
  return { waitedMs, gaveUp: false, holder: null };
}

export async function acquireRunLock(owner, opts = {}) {
  const env = opts.env ?? process.env;
  const dir = opts.dir ?? env.CX_FULL_LOCK_DIR ?? join(tmpdir(), 'cx-full-lock');
  const now = opts.now ?? Date.now;
  const alive = opts.alive ?? isAlive;
  const sleep = opts.sleep ?? realSleep;
  const log = opts.log ?? ((line) => process.stderr.write(`${line}\n`));
  const waitMin = Number(opts.waitMin ?? env.CX_FULL_LOCK_WAIT_MIN ?? 60);
  const waitMs = waitMin * 60 * 1000;
  const inherited = env[LOCK_ENV];

  if (inherited) {
    const h = readHolder(dir);
    if (h && h.token === inherited) return { release() {}, token: inherited, reentrant: true, waitedMs: 0 };
  }

  const token = randomUUID();
  const start = now();
  const info = { owner, pid: process.pid, command: opts.command ?? '', cwd: opts.cwd ?? process.cwd(), since: new Date(start).toISOString(), token };
  let nextLog = start;
  let waited = false;

  for (;;) {
    try {
      mkdirSync(dirname(dir), { recursive: true });
      mkdirSync(dir);
      writeFileSync(join(dir, 'owner.json'), JSON.stringify({ ...info, acquired: new Date(now()).toISOString() }));
      break;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
    }
    const holder = readHolder(dir);
    const stale = ageMs(dir, now) > STALE_MS || (holder && typeof holder.pid === 'number' && !alive(holder.pid));
    if (stale && holder) {
      takeOver(dir, holder);
      continue;
    }
    if (stale) {
      try {
        const away = `${dir}.stale-${process.pid}-${randomUUID().slice(0, 8)}`;
        renameSync(dir, away);
        rmSync(away, { recursive: true, force: true });
      } catch {}
      continue;
    }
    if (now() - start >= waitMs) {
      const e = new Error(`cx full-run lock: gave up after ${Math.round((now() - start) / 1000)} s waiting for ${describe(holder)}`);
      e.code = 75;
      e.holder = holder;
      e.waitedMs = now() - start;
      throw e;
    }
    if (now() >= nextLog) {
      waited = true;
      log(`cx full-run lock: ${owner} waiting for ${describe(holder)}`);
      nextLog = now() + LOG_EVERY_MS;
    }
    await sleep(POLL_MS);
  }

  const waitedMs = now() - start;
  if (waited) log(`cx full-run lock: ${owner} got the lock after ${Math.round(waitedMs / 1000)} s`);
  let released = false;
  return {
    token,
    reentrant: false,
    waitedMs,
    release() {
      if (released) return;
      released = true;
      const h = readHolder(dir);
      if (h && h.token === token) rmSync(dir, { recursive: true, force: true });
    }
  };
}
