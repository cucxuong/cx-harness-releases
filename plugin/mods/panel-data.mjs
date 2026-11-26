import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cxHome } from '../lib/paths.mjs';
import { loadEnv } from '../lib/env.mjs';
import { append } from '../lib/ledger.mjs';
import { buildQueue } from '../lib/queue.mjs';
import { readSession } from '../lib/session.mjs';
import { listProjects, resolveProject } from '../lib/project.mjs';
import { BOARD_FILE, buildBoard } from '../lib/board.mjs';
import { boardInputFromFiles } from '../lib/boardView.mjs';
import { openProposals } from '../lib/proposals.mjs';
import { specInfo } from '../bin/cx-state.mjs';
import { run as askApp } from '../bin/cx-super.mjs';
import { readEvents } from '../hooks/driver.mjs';
import { boardPanel, compactDecision, sessionPanel } from '../lib/panel.mjs';

const APP_MS = 8000;

const QUEUE_TTL_MS = 30 * 1000;
function cachedQueue(now) {
  const f = join(cxHome(), 'state', 'queue-cache.json');
  try {
    if (now - statSync(f).mtimeMs < QUEUE_TTL_MS) return JSON.parse(readFileSync(f, 'utf8'));
  } catch { }
  const q = buildQueue({ now });
  try { mkdirSync(join(cxHome(), 'state'), { recursive: true }); writeFileSync(f, JSON.stringify(q)); } catch { }
  return q;
}

function attached(sessionId) {
  const session = sessionId ? readSession(sessionId) : null;
  const spec = session?.spec && existsSync(session.spec) ? session.spec : null;
  return { session, spec };
}

export function sessionData({ sessionId, cwd, context, rateLimits } = {}, now = Date.now()) {
  const { session, spec } = attached(sessionId);
  const env = loadEnv({ cwd, sessionId }).values;
  const info = spec ? specInfo(spec) : null;
  const events = spec ? readEvents(join(spec, 'ledger.jsonl')) : [];
  const workspace = resolveProject({ cwd, sessionId });
  let queue = null;
  if (!info || !workspace) { try { queue = cachedQueue(now); } catch { queue = []; } }
  const model = sessionPanel({
    workspace, spec: info, events, session, env,
    context, rateLimits, queue, now,
  });
  model.compact = compactDecision({ tokens: context?.tokens ?? session?.context?.tokens, hard: env.CX_CTX_HARD, spec, events, now });
  return model;
}

function boardFiles() {
  return listProjects().map((p) => {
    let board;
    try { board = JSON.parse(readFileSync(join(p.path, BOARD_FILE), 'utf8')); } catch { board = buildBoard(p.path); }
    let proposals = [];
    try { proposals = openProposals(p.path); } catch { }
    return { project: p.name, board, proposals };
  });
}

export async function boardData({ env = process.env, now = Date.now(), ask = askApp } = {}) {
  try {
    const res = await ask(['board'], env, { timeoutMs: APP_MS, autostart: false });
    return boardPanel(res.result?.board ?? {}, { now });
  } catch { }
  return boardPanel(boardInputFromFiles(boardFiles()), { now, offline: true });
}

export function recordCompaction({ sessionId, tokens, result, reason } = {}) {
  const { spec } = attached(sessionId);
  if (!spec) return { ok: false, error: 'no spec attached' };
  const ev = append(join(spec, 'ledger.jsonl'), { type: 'context.compact', session: sessionId, tokens: tokens ?? null, result: String(result), ...(reason ? { reason: String(reason) } : {}) });
  return { ok: true, event: ev.id };
}

export function notifyData({ sessionId, cwd, since } = {}) {
  const ws = resolveProject({ cwd, sessionId })?.path;
  if (!ws) return { toasts: [] };
  if (loadEnv({ cwd, sessionId }).values.CX_NOTIFY !== 'desktop') return { toasts: [] };
  const file = join(ws, 'ledger', 'notify.jsonl');
  if (!existsSync(file)) return { toasts: [] };
  const toasts = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try {
      const ev = JSON.parse(line);
      if (ev?.type !== 'notify' || ev.source === 'server' || !ev.id || (since && String(ev.ts) < since)) continue;
      if (ev.session && sessionId && ev.session !== sessionId) continue;
      toasts.push({ id: ev.id, text: [ev.title ?? ev.event, ev.body].filter(Boolean).join(': ') });
    } catch { }
  }
  return { toasts: toasts.slice(-20) };
}

async function readStdin() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  return raw.trim() ? JSON.parse(raw) : {};
}

async function main() {
  let res;
  try {
    const cmd = process.argv[2];
    if (cmd === 'session') res = sessionData(await readStdin());
    else if (cmd === 'watch') res = await boardData();
    else if (cmd === 'notify') res = notifyData(await readStdin());
    else if (cmd === 'compacted') res = recordCompaction(await readStdin());
    else res = { error: 'usage: panel-data <session|watch|compacted>' };
  } catch (err) {
    res = { error: String(err?.message ?? err) };
  }
  process.stdout.write(JSON.stringify(res) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) await main();
