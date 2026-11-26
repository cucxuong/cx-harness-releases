import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configDirOf, samePath } from './paths.mjs';
import { profileOfWorkspace, readProfiles } from './profiles.mjs';
import { costUnits, sumStats, totalTokens, transcriptStats } from './usage.mjs';

const CLOSE = new Set(['task.end', 'task.failed']);
const ENDED = new Set(['end_turn', 'stop_sequence']);
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };

function readEvents(dir) {
  let text = '';
  try { text = readFileSync(join(dir, 'ledger.jsonl'), 'utf8'); } catch { return []; }
  return text.split('\n').map(parse).filter((e) => e && typeof e === 'object');
}

export function topicSessions(events) {
  const out = [];
  for (const e of events) if (typeof e.session === 'string' && e.session && !out.includes(e.session)) out.push(e.session);
  return out;
}

export function configDirsFor(topicDir, env = process.env) {
  const list = [];
  try {
    const profiles = readProfiles(env);
    list.push(profileOfWorkspace(dirname(dirname(topicDir)), profiles)?.configDir, ...profiles.map((p) => p.configDir));
  } catch { }
  list.push(configDirOf(env));
  return list.filter(Boolean).filter((p, i, all) => all.findIndex((q) => samePath(p, q)) === i);
}

export function findSession(session, configDirs) {
  if (!SAFE_ID.test(String(session))) return null;
  for (const cfg of configDirs) {
    const root = join(cfg, 'projects');
    let projects;
    try { projects = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const p of projects) {
      const main = join(root, p.name, `${session}.jsonl`);
      const folder = join(root, p.name, session);
      if (existsSync(main) || existsSync(folder)) return { configDir: cfg, project: p.name, main: existsSync(main) ? main : null, subagents: join(folder, 'subagents') };
    }
  }
  return null;
}

function head(fd, size) {
  let buf = Buffer.alloc(0);
  let pos = 0;
  let ts = null;
  while (pos < size) {
    const chunk = Buffer.alloc(Math.min(256 * 1024, size - pos));
    const n = readSync(fd, chunk, 0, chunk.length, pos);
    if (!n) break;
    pos += n;
    buf = Buffer.concat([buf, chunk.subarray(0, n)]);
    let i;
    while ((i = buf.indexOf(10)) >= 0 || (pos >= size && buf.length)) {
      const line = (i >= 0 ? buf.subarray(0, i) : buf).toString('utf8');
      buf = i >= 0 ? buf.subarray(i + 1) : Buffer.alloc(0);
      const e = parse(line);
      if (!e) continue;
      if (!ts && typeof e.timestamp === 'string') ts = e.timestamp;
      if (e.type === 'user') {
        const c = e.message?.content;
        const prompt = typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n') : '';
        return { ts: ts ?? e.timestamp ?? null, prompt };
      }
    }
  }
  return { ts, prompt: '' };
}

function tail(fd, size) {
  for (let want = 64 * 1024; ; want *= 4) {
    const len = Math.min(want, size);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= (len === size ? 0 : 1); i--) {
      const e = parse(lines[i]);
      if (e?.type === 'assistant') return e;
    }
    if (len === size) return null;
  }
}

function readAgent(subDir, name) {
  const id = name.slice('agent-'.length, -'.jsonl'.length);
  const file = join(subDir, name);
  const metaFile = join(subDir, `agent-${id}.meta.json`);
  const meta = existsSync(metaFile) ? parse(readFileSync(metaFile, 'utf8')) : null;
  let first = { ts: null, prompt: '' };
  let last = null;
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    if (size) {
      first = head(fd, size);
      last = tail(fd, size);
    }
  } catch { } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const ended = typeof meta?.finished === 'boolean' ? meta.finished : ENDED.has(last?.message?.stop_reason);
  return {
    agent: id, file, meta: meta ? metaFile : null, role: typeof meta?.agentType === 'string' ? meta.agentType : null,
    description: typeof meta?.description === 'string' ? meta.description : '', first_ts: first.ts, prompt: first.prompt, ended,
  };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (text, id) => new RegExp(`(?<![A-Za-z0-9.])${esc(id)}(?![0-9]|\\.[0-9])`).test(text);

function openAt(timeline, session, t) {
  const open = new Set();
  if (Number.isNaN(t)) return open;
  for (const e of timeline) {
    if (e.t > t) break;
    if (e.type === 'task.start' && (session === null || e.session === session)) open.add(e.task);
    else if (CLOSE.has(e.type)) open.delete(e.task);
  }
  return open;
}

const START_WINDOW_MS = 120_000;

function startsAfter(timeline, session, t) {
  const open = new Set();
  if (Number.isNaN(t)) return open;
  for (const e of timeline) {
    if (e.t > t + START_WINDOW_MS) break;
    if (e.type === 'task.start' && e.t >= t && e.session === session) open.add(e.task);
  }
  return open;
}

function assign(agent, own, topicOpen, after) {
  const pick = (open) => (text) => {
    const hit = [...open].filter((id) => names(text, id));
    return hit.length === 1 ? hit[0] : null;
  };
  const named = (open) => pick(open)(agent.description) ?? pick(open)(agent.prompt);
  const byId = named(own);
  if (byId) return { ticket: byId, by: 'id' };
  if (own.size === 1) return { ticket: [...own][0], by: 'only' };
  const byTopic = own.size === 0 ? named(topicOpen) : null;
  if (byTopic) return { ticket: byTopic, by: 'topic' };
  const byAfter = own.size === 0 ? named(after) : null;
  if (byAfter) return { ticket: byAfter, by: 'start-after' };
  return { ticket: null, by: null };
}

export function mapTicketAgents(topicDir, { configDirs = configDirsFor(topicDir), events = readEvents(topicDir) } = {}) {
  const timeline = events
    .filter((e) => typeof e.task === 'string' && (e.type === 'task.start' || CLOSE.has(e.type)))
    .map((e) => ({ ...e, t: Date.parse(e.ts) }))
    .filter((e) => !Number.isNaN(e.t))
    .sort((a, b) => a.t - b.t);
  const sessions = [];
  const agents = [];
  for (const session of topicSessions(events)) {
    const found = findSession(session, configDirs);
    if (!found) { sessions.push({ session, found: false }); continue; }
    sessions.push({ session, found: true, configDir: found.configDir, project: found.project, main: found.main });
    let files = [];
    try { files = readdirSync(found.subagents).filter((n) => /^agent-.+\.jsonl$/.test(n)).sort(); } catch { }
    for (const name of files) {
      const a = readAgent(found.subagents, name);
      const t = Date.parse(a.first_ts);
      const { ticket, by } = assign(a, openAt(timeline, session, t), openAt(timeline, null, t), startsAfter(timeline, session, t));
      delete a.prompt;
      agents.push({ session, ...a, ticket, by });
    }
  }
  return { events, sessions, agents };
}

const round2 = (x) => Math.round(x * 100) / 100;

export function usageFields(stats) {
  return { usage: stats.usage, raw: totalTokens(stats.usage), cost: round2(costUnits(stats.usage)), calls: stats.calls, peak_context: stats.peak_context };
}

function agentsUsage(list, statsOf) {
  const read = [];
  const missing = [];
  for (const a of list) {
    const s = statsOf(a.file);
    if (s) read.push(s);
    else missing.push(a.agent);
  }
  const sum = sumStats(read);
  return {
    ...(sum ? usageFields(sum) : {}), agents: read.length,
    ...(list.some((a) => !a.ended) && { usage_partial: true }), ...(missing.length && { usage_missing: missing }),
  };
}

export function ticketUsage(map, ticket, statsOf = transcriptStats) {
  const list = map.agents.filter((a) => a.ticket === ticket);
  const gone = map.sessions
    .filter((s) => !s.found && map.events.some((e) => e.type === 'task.start' && e.task === ticket && e.session === s.session))
    .map((s) => s.session);
  if (!list.length) return gone.length ? { agents: 0, usage_missing: gone } : null;
  const u = agentsUsage(list, statsOf);
  return gone.length ? { ...u, usage_missing: [...(u.usage_missing ?? []), ...gone] } : u;
}

const share = (part, whole) => (whole ? Math.round((part / whole) * 10000) / 10000 : 0);
export const roleClass = (role) => (/worker/i.test(role ?? '') || role === 'fork' ? 'workers' :/review|critic/i.test(role ?? '') ? 'reviewers' : 'other');

export function topicUsage(topicDir, opts = {}) {
  return topicUsageOf(mapTicketAgents(topicDir, opts));
}

export function topicUsageOf(map) {
  const cache = new Map();
  const statsOf = (f) => {
    if (!cache.has(f)) cache.set(f, f ? transcriptStats(f) : null);
    return cache.get(f);
  };
  const order = [];
  for (const e of map.events) if (e.type === 'task.start' && typeof e.task === 'string' && !order.includes(e.task)) order.push(e.task);
  for (const a of map.agents) if (a.ticket && !order.includes(a.ticket)) order.push(a.ticket);
  const tickets = Object.fromEntries(order.map((id) => [id, ticketUsage(map, id, statsOf) ?? { agents: 0 }]));
  const unassigned = agentsUsage(map.agents.filter((a) => !a.ticket), statsOf);
  const coordinators = map.sessions.map((s) => {
    const st = s.found && s.main ? statsOf(s.main) : null;
    return { session: s.session, found: s.found, ...(s.project && { project: s.project }), ...(st ? usageFields(st) : { usage_missing: [s.session] }) };
  });

  const parts = [
    ...map.sessions.map((s) => ({ cls: 'coordinator', st: s.found && s.main ? statsOf(s.main) : null })),
    ...map.agents.map((a) => ({ cls: roleClass(a.role), st: statsOf(a.file) })),
  ].filter((p) => p.st);
  const sum = sumStats(parts.map((p) => p.st));
  const total = sum ? usageFields(sum) : { raw: 0, cost: 0 };
  const costBy = (cls) => parts.filter((p) => p.cls === cls).reduce((n, p) => n + costUnits(p.st.usage), 0);
  const allCost = costUnits(sum?.usage ?? { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });
  const totals = {
    ...total,
    shares: Object.fromEntries(['coordinator', 'workers', 'reviewers', 'other'].map((c) => [c, share(costBy(c), allCost)])),
    unassigned_share: share(unassigned.cost ?? 0, allCost),
  };

  const rows = [...Object.values(tickets), unassigned, ...coordinators].reduce((n, x) => n + (x.raw ?? 0), 0);
  let transcripts = 0;
  for (const s of map.sessions.filter((x) => x.found)) {
    const found = findSession(s.session, [s.configDir]);
    const files = [found.main];
    try { files.push(...readdirSync(found.subagents).filter((n) => /^agent-.+\.jsonl$/.test(n)).map((n) => join(found.subagents, n))); } catch { }
    for (const f of files) {
      const st = f && transcriptStats(f);
      if (st) transcripts += totalTokens(st.usage);
    }
  }
  return {
    sessions: map.sessions,
    agents: map.agents.map((a) => ({ agent: a.agent, session: a.session, ticket: a.ticket, by: a.by, role: a.role, ended: a.ended, raw: statsOf(a.file) ? totalTokens(statsOf(a.file).usage) : null })),
    tickets, unassigned, coordinators, totals, rows_raw: rows, transcripts_raw: transcripts, conserved: rows === transcripts,
  };
}
