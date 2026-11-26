import { dirname, join } from 'node:path';
import { ledgerFiles, readTickets } from '../topic.mjs';
import { append as appendLedger, setTaskStatus } from '../ledger.mjs';
import { syncSpecStatus } from '../specStatus.mjs';
import { deferredWait } from '../deferred.mjs';
import { cxHome, normPath } from '../paths.mjs';
import { NEXT } from '../next.mjs';
import { closingUsage, usageIndex } from '../closingUsage.mjs';
import { publishTopic } from '../board.mjs';
import { agentUsage, clip, fail, gitIn, jsonl, out, read, specDir, ticketOrFail, workDir, workerHold } from './common.mjs';

const HELD = new Set(['blocked', 'abandoned', 'skipped']);
function heldStatus(dir, ticket) {
  const status = String(ticket.status ?? '').trim();
  const first = status.toLowerCase().split(/[\s:(]/)[0];
  if (HELD.has(first)) return status;
  if (first !== 'deferred') return null;
  const done = new Set(readTickets(dir).filter((t) => /^done\b/i.test(String(t.status ?? '').trim())).map((t) => t.id));
  return deferredWait({ status, depends: ticket.depends ?? [] }, done, Date.now()).met ? null : status;
}

export function cmdStart({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: start <spec-dir> <task-id> --kind agent|fork|inline [--model <m> --effort <e>] [--coord-ctx <tokens>] [--agent <worker id>] [--repo <path>]');
  const dir = specDir(dirArg, flags);
  const { kind } = flags;
  if (kind !== 'agent' && kind !== 'fork' && kind !== 'inline') fail('start needs --kind agent|fork|inline');
  if (kind !== 'inline' && (!flags.model || !flags.effort)) fail(`start --kind ${kind} needs --model and --effort`);
  if (flags.role !== undefined && flags.role !== 'tester') fail(`unknown --role: ${flags.role} (tester)`);
  const tester = flags.role === 'tester';
  if (tester && kind === 'inline') fail('start --role tester needs --kind agent or fork');
  const held = heldStatus(dir, ticketOrFail(dir, id));
  if (held) fail(`task ${id} is ${held}: not started. Reopen it first: cx-exec status <spec-dir> ${id} pending`);
  const ctx = Number(flags['coord-ctx']);
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  const h = gitIn(workDir(dir, flags), ['rev-parse', 'HEAD']);
  const head = h.status === 0 ? h.stdout.trim() : null;
  const ev = {
    type: 'task.start', task: id, model: flags.model ?? null, effort: flags.effort ?? null, kind, ...(tester && { role: 'tester' }), dod: 2,
    ...(flags['coord-ctx'] !== undefined && Number.isFinite(ctx) ? { coord_ctx: ctx } : {}), ...(session ? { session } : {}),
    ...(head && { head }), ...(flags.agent && { agent: String(flags.agent) }),
    attempt: 1 + jsonl(join(dir, 'ledger.jsonl')).filter((e) => e.type === 'task.start' && e.task === id && e.role !== 'tester').length,
  };
  appendLedger(join(dir, 'ledger.jsonl'), ev);
  setTaskStatus(dir, id, kind === 'inline' ? 'running (inline)' : `running (${tester ? 'tester' : kind} ${flags.model}/${flags.effort})`);
  publishTopic(dir);
  out({ ok: true, ...ev });
}

const HAND_STATUS = new Set(['pending', 'blocked', 'deferred', 'abandoned', 'skipped', 'stale', 'failed']);
export function cmdStatus({ pos, flags }) {
  const [dirArg, id, ...words] = pos;
  const status = words.join(' ').replace(/\s+/g, ' ').trim();
  const first = status.toLowerCase().split(/[\s:(]/)[0];
  if (!dirArg || !id || !HAND_STATUS.has(first)) fail(`usage: status <spec-dir> <task-id> <${[...HAND_STATUS].join('|')}>[: <reason>]`);
  const dir = specDir(dirArg, flags);
  ticketOrFail(dir, id);
  const hold = first === 'pending' ? workerHold(dir, id) : null;
  if (hold && !hold.cleaned) fail(`${hold.text}: ${id} stays out of pending until its old worker is cleaned up (TaskStop, then cx-exec stopped <spec-dir> ${id} --agent <id>)`);
  setTaskStatus(dir, id, status);
  const ev = appendLedger(join(dir, 'ledger.jsonl'), { type: 'task.status', task: id, status });
  const specStatus = syncSpecStatus(dir);
  publishTopic(dir);
  out({ ok: true, task: id, status, event: ev.id, ...(specStatus && { spec_status: specStatus }) });
}

export function cmdFail({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: fail <spec-dir> <task-id> [--reason <text>]');
  const dir = specDir(dirArg, flags);
  ticketOrFail(dir, id);
  const ledger = join(dir, 'ledger.jsonl');
  const second = jsonl(ledger).some((e) => e.type === 'task.failed' && e.task === id);
  const ev = { type: 'task.failed', task: id, ...(flags.reason ? { reason: clip(String(flags.reason), 300) } : {}), ...agentUsage(dir, id) };
  appendLedger(ledger, ev);
  out({ ok: true, ...ev, next: second ? NEXT.failSecond : NEXT.failFirst });
}

const RUNAWAY = 2;
const MIN_HISTORY = 3;

function durationsMin(dir, tier, kind) {
  const files = [join(dir, 'ledger.jsonl'), ...ledgerFiles(dirname(dirname(dir)))].map((f) => normPath(f));
  const out = [];
  for (const f of new Set(files)) {
    const started = new Map();
    for (const l of read(f).split('\n')) {
      let e;
      try { e = JSON.parse(l); } catch { continue; }
      const t = Date.parse(e.ts);
      if (e.type === 'task.start' && e.task && !Number.isNaN(t)) started.set(e.task, t);
      else if (e.type === 'task.end' && started.has(e.task) && e.tier === tier && (e.kind ?? 'agent') === kind && !Number.isNaN(t)) {
        out.push((t - started.get(e.task)) / 60000);
        started.delete(e.task);
      }
    }
  }
  return out;
}

const p90 = (xs) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(0.9 * xs.length) - 1)];

function costsOf(dir, tier, kind) {
  const files = [join(dir, 'ledger.jsonl'), ...ledgerFiles(dirname(dirname(dir)))].map((f) => normPath(f));
  const out = [];
  for (const f of new Set(files)) {
    const evs = jsonl(f);
    const idx = usageIndex(evs);
    for (const e of evs) {
      if (e.type !== 'task.end' || e.tier !== tier || (e.kind ?? 'agent') !== kind) continue;
      const c = closingUsage(e, idx)?.cost;
      if (c != null && Number.isFinite(Number(c))) out.push(Number(c));
    }
  }
  return out;
}

export async function cmdCheck({ pos, flags }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id) fail('usage: check <spec-dir> <task-id> --tokens <n> --minutes <m> [--kind agent|fork] [--agent <worker id>]');
  const dir = specDir(dirArg, flags);
  const tokens = flags.tokens === undefined ? null : Number(flags.tokens);
  const minutes = flags.minutes === undefined ? null : Number(flags.minutes);
  for (const [k, v] of [['--tokens', tokens], ['--minutes', minutes]]) if (v !== null && !(v >= 0)) fail(`bad ${k}`);
  const row = ticketOrFail(dir, id);
  const kind = flags.kind ?? 'agent';
  const reasons = [];
  const budget = Number(row.budget);
  const limits = {};
  const usage = agentUsage(dir, id);
  const costHist = Number.isFinite(Number(usage.cost)) && usage.cost != null ? costsOf(dir, row.tier, kind) : [];
  const byCost = costHist.length >= MIN_HISTORY;
  let source = 'reported';
  if (byCost) {
    source = 'transcript';
    limits.cost = Math.round(RUNAWAY * p90(costHist) * 100) / 100;
    if (usage.cost > limits.cost) reasons.push(`cost ${usage.cost} > 2x p90 ${limits.cost / RUNAWAY} (tier ${row.tier}, ${kind}, n=${costHist.length})`);
  } else if (Number.isFinite(budget) && budget > 0) {
    limits.tokens = RUNAWAY * budget;
    if (tokens !== null && tokens > limits.tokens) reasons.push(`tokens ${tokens} > 2x budget ${budget}`);
  }
  const hist = durationsMin(dir, row.tier, kind);
  if (hist.length >= MIN_HISTORY) {
    limits.minutes = Math.round(RUNAWAY * p90(hist) * 100) / 100;
    if (minutes !== null && minutes > limits.minutes) reasons.push(`minutes ${minutes} > 2x p90 ${limits.minutes / RUNAWAY} (tier ${row.tier}, ${kind}, n=${hist.length})`);
  }
  let loop = false;
  if (flags.agent) {
    const { loopStop } = await import('../loop.mjs');
    const hit = loopStop(cxHome(), flags.agent);
    if (hit) {
      loop = true;
      reasons.push(`loop: ${hit.rule} after ${hit.redirects} redirects: ${hit.detail}`);
    }
  }
  const verdict = reasons.length ? 'stop' : 'continue';
  if (verdict === 'stop') appendLedger(join(dir, 'ledger.jsonl'), { type: 'task.stopped', task: id, tier: row.tier, kind, tokens, minutes, reasons, ...(loop && { reason: 'loop' }), ...usage });
  out({ ok: true, task: id, verdict, ...(loop && { reason: 'loop' }), reasons, limits, source, ...(verdict === 'stop' && { next: loop ? NEXT.stopLoop : NEXT.stop }) });
}
