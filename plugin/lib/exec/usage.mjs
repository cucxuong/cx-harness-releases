import { basename, dirname } from 'node:path';
import { isTopicDir, ledgerFiles, topicFm } from '../topic.mjs';
import { append as appendLedger } from '../ledger.mjs';
import { normPath } from '../paths.mjs';
import { projectPath, resolveProject } from '../project.mjs';
import { configDirsFor, mapTicketAgents, ticketUsage, topicUsage } from '../ticketAgents.mjs';
import { closingUsage, usageIndex } from '../closingUsage.mjs';
import { fail, jsonl, out, specDir } from './common.mjs';

function backfillUsage(flags) {
  const ws = flags.project ? projectPath(flags.project) : resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path;
  if (!ws) fail(`project not found: ${flags.project ?? '(none for this folder)'}`);
  const skipped = {};
  const skip = (reason, n = 1) => { skipped[reason] = (skipped[reason] ?? 0) + n; };
  const unassigned = new Set();
  const now = new Date().toISOString();
  let filled = 0;
  for (const file of ledgerFiles(normPath(ws))) {
    const dir = dirname(file);
    const events = jsonl(file);
    const idx = flags.redo ? null : usageIndex(events);
    const startsOf = (task) => events.filter((e) => e.type === 'task.start' && e.task === task);
    const todo = events.filter((e) => ['task.end', 'task.failed', 'task.stopped'].includes(e.type) && e.id && typeof e.task === 'string'
      && !closingUsage(e, idx) && startsOf(e.task).at(-1)?.kind === 'agent');
    if (!todo.length) continue;
    if (!isTopicDir(dir) || !['done', 'abandoned'].includes(String(topicFm(dir).status ?? ''))) { skip('topic not finished', todo.length); continue; }
    const map = mapTicketAgents(dir, { configDirs: configDirsFor(dir), events });
    for (const a of map.agents) if (!a.ticket) unassigned.add(`${a.session}/${a.agent}`);
    const usageOf = new Map();
    for (const e of todo) {
      const sessions = startsOf(e.task).map((s) => s.session).filter(Boolean);
      if (!sessions.length) { skip('no session'); continue; }
      if (!sessions.some((s) => map.sessions.find((x) => x.session === s)?.found)) { skip('transcript folder gone'); continue; }
      const t = Date.parse(e.ts);
      const mine = map.agents.filter((a) => a.ticket === e.task && !(Date.parse(a.first_ts) > t));
      const key = `${e.task}|${mine.map((a) => a.agent).join(',')}`;
      if (!usageOf.has(key)) usageOf.set(key, mine.length ? ticketUsage({ ...map, agents: mine }, e.task) : null);
      const u = usageOf.get(key);
      if (!u) { skip('no agent'); continue; }
      if (!u.usage) { skip('no usage in transcripts'); continue; }
      if (!flags['dry-run']) appendLedger(file, { type: 'task.usage', ts: e.ts, ref: e.id, task: e.task, ...u, source: 'backfill', backfilled_at: now });
      filled++;
    }
  }
  out({ filled, skipped, unassigned: unassigned.size });
}

export function cmdUsage({ pos, flags }) {
  if (flags.backfill) return backfillUsage(flags);
  const [dirArg] = pos;
  if (!dirArg) fail('usage: usage <spec-dir> [--json]');
  const dir = specDir(dirArg, flags);
  let r;
  try { r = topicUsage(dir, { configDirs: configDirsFor(dir) }); } catch (e) { fail(e.message); }
  if (flags.json) out({ ok: r.conserved, topic: basename(dir), ...r });
  else {
    const cols = ['agents', 'calls', 'input', 'output', 'cache_read', 'write_5m', 'write_1h', 'raw', 'cost', 'peak'];
    const cells = (x) => {
      const u = x.usage;
      return [x.agents ?? '', x.calls ?? '', u?.input, u?.output, u?.cache_read, u?.cache_write_5m, u?.cache_write_1h, x.raw, x.cost === undefined ? undefined : Math.round(x.cost), x.peak_context]
        .map((v) => (v === undefined || v === '' ? '-' : String(v)));
    };
    const flagsOf = (x) => [x.usage_partial && 'partial', x.usage_missing?.length && `missing ${x.usage_missing.join(' ')}`].filter(Boolean).join('; ');
    const rows = [
      ...Object.entries(r.tickets).map(([id, x]) => [id, ...cells(x), flagsOf(x)]),
      ['unassigned', ...cells(r.unassigned), flagsOf(r.unassigned)],
      ...r.coordinators.map((c) => [`coord ${c.session.slice(0, 8)}`, ...cells({ ...c, agents: '' }), c.found ? (c.usage ? '' : 'main transcript missing') : 'session not found']),
      ['total', ...cells({ ...r.totals, agents: r.agents.length }), ''],
    ];
    const head = ['', ...cols, ''];
    const width = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
    const line = (row) => row.map((v, i) => (i === 0 || i === row.length - 1 ? v.padEnd(width[i]) : v.padStart(width[i]))).join('  ').trimEnd();
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    const s = r.totals.shares;
    process.stdout.write([
      `topic ${basename(dir)}: ${r.sessions.length} session(s), ${r.agents.length} agent(s)`,
      line(head),
      ...rows.map(line),
      `cost shares: coordinator ${pct(s.coordinator)}, workers ${pct(s.workers)}, reviewers ${pct(s.reviewers)}, other ${pct(s.other)}; unassigned ${pct(r.totals.unassigned_share)}`,
      `conserved: ${r.conserved ? 'yes' : 'no'} (rows raw ${r.rows_raw}, sum of every transcript ${r.transcripts_raw})`,
      '',
    ].join('\n'));
  }
  if (!r.conserved) process.exit(1);
}
