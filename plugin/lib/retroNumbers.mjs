import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ledgerFacts, readEvents } from './board.mjs';
import { readTickets, topicFm } from './topic.mjs';
import { closingUsage, usageIndex } from './closingUsage.mjs';
import { topicUsage } from './ticketAgents.mjs';

export const RETRO_FILE = 'retro.md';
export const PENDING_LINE = 'knowledge pass: pending';

const kind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';
const fmt = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const day = (ts) => (typeof ts === 'string' && ts.length >= 10 ? ts.slice(0, 10) : null);
const times = (n) => (n === 1 ? 'once' : `${n} times`);

export function retroNumbers({ id, status = null, tickets = [], events = [], coordinatorShare = null, ticketUsage = null } = {}) {
  const facts = ledgerFacts(events);
  const usageIdx = usageIndex(events);
  const num = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);
  const found = (t) => {
    const u = ticketUsage?.[t];
    return u && (num(u.cost) != null || num(u.raw) != null) ? { cost: num(u.cost), raw: num(u.raw) } : null;
  };
  const usage = [];
  {
    const ended = new Map();
    for (const e of events) if (e.task && (e.type === 'task.end' || e.type === 'task.done')) ended.set(e.task, [...(ended.get(e.task) ?? []), e]);
    const startKinds = new Map();
    for (const e of events) if (e.task && e.type === 'task.start') startKinds.set(e.task, [...(startKinds.get(e.task) ?? []), e.kind]);
    for (const t of [...new Set([...tickets.map((x) => x.id), ...ended.keys()])]) {
      let got = found(t);
      if (!got) {
        for (const e of [...(ended.get(t) ?? [])].reverse()) {
          const cu = closingUsage(e, usageIdx);
          const c = { cost: num(cu?.cost), raw: num(cu?.raw) };
          if (c.cost != null || c.raw != null) { got = c; break; }
        }
      }
      const kinds = startKinds.get(t) ?? [];
      const inline = !got && kinds.length > 0 && kinds.every((k) => k === 'inline');
      usage.push({ ticket: t, cost: got?.cost ?? null, raw: got?.raw ?? null, ...(inline && { inline: true }) });
    }
  }
  const ends = events.filter((e) => e.type === 'task.end' || e.type === 'task.done');
  const starts = events.filter((e) => e.type === 'task.start');
  const recorded = starts.length + ends.length > 0;
  const tierOf = new Map(tickets.map((t) => [t.id, t.tier || null]));
  for (const e of ends) if (e.task && !tierOf.get(e.task) && e.tier) tierOf.set(e.task, e.tier);

  const ids = [...new Set([...tickets.map((t) => t.id), ...ends.map((e) => e.task).filter(Boolean)])];
  const byTier = new Map();
  for (const ticket of ids) {
    const tier = tierOf.get(ticket) || 'none';
    const row = byTier.get(tier) ?? byTier.set(tier, { tier, tickets: 0, tokens: 0, counted: 0 }).get(tier);
    const tokens = found(ticket)?.raw ?? facts.get(ticket)?.tokens ?? 0;
    row.tickets += 1;
    row.tokens += tokens;
    if (tokens > 0) row.counted += 1;
  }
  const tiers = [...byTier.values()].map((r) => ({ ...r, avg: r.counted ? Math.round(r.tokens / r.counted) : null })).sort((a, b) => b.tokens - a.tokens || a.tier.localeCompare(b.tier));

  const trouble = [];
  const startsOf = new Map();
  for (const e of starts) if (e.task) startsOf.set(e.task, (startsOf.get(e.task) ?? 0) + 1);
  for (const [ticket, n] of startsOf) if (n > 1) trouble.push({ ticket, what: `started ${times(n)}` });
  for (const e of events) {
    if (e.type === 'task.failed') trouble.push({ ticket: e.task ?? null, what: `failed${e.reason ? `: ${e.reason}` : ''}` });
    if (e.type === 'task.stopped') trouble.push({ ticket: e.task ?? null, what: `stopped${Array.isArray(e.reasons) && e.reasons.length ? `: ${e.reasons.join('; ')}` : ''}` });
  }
  for (const t of tickets) {
    const k = kind(t.status);
    if (k === 'blocked' || k === 'failed') trouble.push({ ticket: t.id, what: `ended ${String(t.status).trim()}` });
  }
  const count = (type) => events.filter((e) => e.type === type).length;
  for (const [type, text] of [
    ['driver.stalled', 'the driver stalled'],
    ['loop.redirect', 'a loop was redirected'],
    ['watch.relaunch', 'the watchdog relaunched a worker'],
    ['watch.blocked', 'the watchdog marked a ticket blocked'],
  ]) {
    const n = count(type);
    if (n > 0) trouble.push({ ticket: null, what: `${text} ${times(n)}` });
  }

  const merged = [];
  const add = (m) => {
    if (m.pr == null && m.commit == null) return;
    if (!merged.some((x) => x.ticket === m.ticket && x.pr === m.pr && x.commit === m.commit)) merged.push(m);
  };
  for (const e of events) {
    if (e.type === 'spec.merged') add({ ticket: e.ticket ?? null, pr: e.pr ?? null, commit: e.commit ?? null });
    if (e.type === 'git.finish' && e.pr_url) add({ ticket: null, pr: Number(/\/pull\/(\d+)/.exec(e.pr_url)?.[1]) || e.pr_url, commit: null });
  }

  const testerEvents = (type) => events.filter((e) => e.type === type);
  const tester = {
    runs: testerEvents('tester.tests').length,
    tokens: [...testerEvents('tester.tests'), ...testerEvents('tester.amend')].reduce((a, e) => a + (Number.isFinite(Number(e.tokens)) ? Number(e.tokens) : 0), 0),
    amends: testerEvents('tester.amend').length,
    disputes: testerEvents('tester.dispute').length,
  };

  const last = (type) => events.filter((e) => e.type === type).at(-1)?.ts;
  const closedAt = last('spec.done') ?? last('spec.merged') ?? events.at(-1)?.ts ?? null;
  return {
    id,
    status,
    closed: day(closedAt),
    closedAt,
    done: tickets.filter((t) => kind(t.status) === 'done').length,
    total: tickets.length,
    tokens: tiers.reduce((a, r) => a + r.tokens, 0),
    tiers,
    trouble,
    tester,
    merged,
    recorded,
    usage,
    coordinator_share: Number.isFinite(coordinatorShare) ? coordinatorShare : null,
    tickets: tickets.map((t) => ({ id: t.id, title: t.title ?? '', status: String(t.status || 'pending').trim() })),
  };
}

export function retroMarkdown(n) {
  const out = [`# Retro: ${n.id}`, `Closed: ${n.closed ?? 'unknown'}  Tasks: ${n.done}/${n.total}  Tokens: ${n.recorded ? fmt(n.tokens) : 'not recorded'}`, ''];
  out.push('## Cost per task by tier');
  if (n.recorded) {
    out.push('| Tier | Tasks | Tokens | Avg per task | Notes |', '|---|---|---|---|---|');
    for (const r of n.tiers) {
      out.push(`| ${r.tier} | ${r.tickets} | ${r.counted ? fmt(r.tokens) : 'n/a'} | ${r.avg == null ? 'n/a' : fmt(r.avg)} `
        + `| ${r.tickets - r.counted > 0 ? `${r.tickets - r.counted} with no token count` : ''} |`);
    }
  } else {
    out.push('No numbers were recorded: the topic ran outside the flow, so its ledger holds no ticket run.');
    for (const t of n.tickets) out.push(`- ${t.id} ${t.title}: ${t.status}`);
  }
  if (n.recorded) {
    out.push('', '## Usage per ticket (cost units, raw tokens)');
    for (const u of n.usage) {
      out.push(`- ${u.ticket}: ${u.inline ? "inline: part of the coordinator's cost" : u.cost == null && u.raw == null ? 'not measured'
        : `cost ${u.cost == null ? 'not measured' : u.cost}, raw ${u.raw == null ? 'not measured' : u.raw}`}`);
    }
    out.push(`Coordinator share of the cost: ${n.coordinator_share == null ? 'not measured' : `${Math.round(n.coordinator_share * 100)}%`}`);
  }
  out.push('', '## Trouble');
  if (n.trouble.length) for (const t of n.trouble) out.push(`- ${t.ticket ? `${t.ticket}: ` : ''}${t.what}`);
  else out.push(n.recorded ? '- none in the ledger' : '- none recorded');
  if (n.tester && n.tester.runs + n.tester.amends + n.tester.disputes > 0) {
    out.push('', `Tester: ${n.tester.runs} runs, ${n.tester.tokens} tokens, ${n.tester.amends} amends, ${n.tester.disputes} disputes`);
  }
  if (n.merged.length) {
    out.push('', '## Merged');
    for (const m of n.merged) out.push(`- ${m.ticket ? `${m.ticket}: ` : ''}${typeof m.pr === 'number' ? `PR #${m.pr}` : m.pr ?? 'no pull request'}${m.commit ? `, ${m.commit}` : ''}`);
  }
  return out.join('\n') + '\n';
}

export function coordinatorShareOf(totals) {
  const share = totals?.shares?.coordinator;
  return totals && totals.cost > 0 && totals.raw > 0 && Number.isFinite(share) ? share : null;
}

export function readRetroNumbers(dir) {
  const fm = topicFm(dir);
  let coordinatorShare = null;
  let ticketUsage = null;
  try {
    const u = topicUsage(dir);
    coordinatorShare = coordinatorShareOf(u.totals);
    ticketUsage = Object.fromEntries(Object.entries(u.tickets).filter(([, v]) => v.agents > 0 && Number.isFinite(v.raw)).map(([k, v]) => [k, { cost: v.cost, raw: v.raw }]));
  } catch { }
  return retroNumbers({ id: fm.id || basename(dir), status: fm.status || null, tickets: readTickets(dir), events: readEvents(join(dir, 'ledger.jsonl')), coordinatorShare, ticketUsage });
}

export function retroState(dir) {
  const file = join(dir, RETRO_FILE);
  if (!existsSync(file)) return 'none';
  return readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.trim() === PENDING_LINE) ? 'pending' : 'done';
}

export function writeRetroNumbers(dir) {
  if (retroState(dir) !== 'none') return { written: false, state: retroState(dir) };
  writeFileSync(join(dir, RETRO_FILE), `${retroMarkdown(readRetroNumbers(dir))}\n${PENDING_LINE}\n`);
  return { written: true, state: 'pending' };
}
