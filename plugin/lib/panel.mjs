import { progressModel } from './progress.mjs';
import { boardLines, boardModel } from './boardView.mjs';

export const PANE_ID = 'cx';
export const STALL = 3;
export const CHECKPOINT_FRESH_MS = 30 * 60 * 1000;

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const statusKind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';
const clip = (s, n) => (n <= 0 ? '' : s.length > n ? s.slice(0, Math.max(0, n - 1)) + '~' : s);
export const fmtTokens = (n) => (n == null ? '?' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function taskWorker(row, events = []) {
  const m = /\((\w+)\s+([\w.:-]+)\/([\w-]+)\)/.exec(row.status || '');
  if (m) return { kind: m[1], model: m[2], effort: m[3] };
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.task === row.id && (e.type === 'task.done' || e.type === 'task.end') && e.model) {
      return { kind: e.kind ?? 'agent', model: String(e.model), effort: e.effort ? String(e.effort) : null };
    }
  }
  return { kind: row.tier === 'inline' ? 'inline' : null, model: null, effort: null };
}

export function pendingOf(events = []) {
  const open = new Map();
  for (const e of events) {
    if (e?.type === 'decision.pending') open.set(e.ref, e);
    else if (e?.type === 'decision.resolved') open.delete(e.ref);
  }
  return [...open.values()];
}

const SPEC_OK = new Set(['approved', 'planned', 'in-progress', 'implementing', 'running', 'done', 'abandoned', 'implemented', 'closed']);

export function sessionPanel({ workspace = null, spec = null, events = [], session = null, env = {}, context = null, rateLimits = [], reserve = null, queue = null, now = 0 } = {}) {
  const soft = num(env.CX_CTX_SOFT);
  const hard = num(env.CX_CTX_HARD);
  const tokens = num(context?.tokens) ?? num(session?.context?.tokens);
  const window = num(context?.window) ?? num(session?.context?.window);
  const level = tokens == null ? 'unknown' : hard != null && tokens > hard ? 'hard' : soft != null && tokens > soft ? 'soft' : 'ok';

  let windows = (rateLimits ?? []).filter((r) => num(r?.percentUsed) != null)
    .map((r) => ({ kind: String(r.kind), remainingPct: Math.max(0, Math.round(100 - num(r.percentUsed))), resetsAt: r.resetsAt ?? null }));
  if (!windows.length && session?.limits) {
    windows = Object.entries(session.limits).filter(([, l]) => num(l?.used_percentage) != null)
      .map(([kind, l]) => ({ kind, remainingPct: Math.max(0, Math.round(100 - num(l.used_percentage))), resetsAt: l.resets_at ?? null }));
  }

  const rows = spec?.rows ?? [];
  const tasks = rows.map((r) => ({ id: r.id, title: r.task, tier: r.tier, status: statusKind(r.status), statusText: r.status || 'pending', worker: taskWorker(r, events) }));
  const decisions = pendingOf(events);
  const progress = progressModel({ rows, events, now });
  for (const r of progress.running) {
    if (!r.model) { const w = tasks.find((t) => t.id === r.id)?.worker; if (w) Object.assign(r, { kind: r.kind ?? w.kind, model: w.model, effort: w.effort }); }
  }
  const pending = decisions.map((d) => ({ kind: 'decision', ref: String(d.ref ?? ''), text: String(d.question ?? d.point ?? d.action ?? d.command ?? '') }));
  if (spec && spec.status && !SPEC_OK.has(String(spec.status))) pending.push({ kind: 'approval', ref: spec.id, text: `spec status ${spec.status}` });

  const on = String(env.CX_AUTOPILOT ?? 'on') !== 'off';
  const stops = num(session?.stops?.count) ?? 0;
  let reason = null;
  if (!on) reason = 'CX_AUTOPILOT=off';
  else if (!spec) reason = 'no spec attached';
  else if (!spec.next) reason = 'no ready task';
  else if (decisions.length) reason = 'waiting on a decision';
  else if (stops >= STALL) reason = `stalled (${stops} stops)`;

  return {
    view: 'session', at: now,
    workspace: workspace ? { name: workspace.name, via: workspace.via ?? null } : null,
    spec: spec ? { id: spec.id, dir: spec.dir, status: spec.status ?? null, next: spec.next ?? null, done: progress.progress.done, total: progress.progress.total } : null,
    progress,
    tasks,
    context: { tokens, window, soft, hard, level },
    usage: { windows, reserve: num(reserve) ?? num(env.CX_RESERVE) },
    autopilot: { on, continues: reason === null, reason, stops },
    pending,
    specs: queue && (!spec || !workspace) ? specRows(queue) : null,
  };
}

const RANK = { running: 0, ready: 1 };
export function specRows(queue = []) {
  const rank = (e) => RANK[e.state] ?? 2;
  return queue.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map(({ e }) => ({
    workspace: e.workspace ?? '', spec: e.id, status: e.state,
    progress: { done: e.progress?.done ?? 0, total: e.progress?.total ?? 0 },
    current: e.current ?? null, next: e.nextTask ?? null,
    duration: e.duration ?? '-', lastActivity: e.lastActivity ?? '-',
  }));
}

export function boardPanel(input = {}, { now = 0, offline = false } = {}) {
  return { view: 'board', at: now, offline, board: boardModel(input, { now }) };
}

export function compactDecision({ tokens, hard, spec, events = [], now = 0, freshMs = CHECKPOINT_FRESH_MS } = {}) {
  const t = num(tokens);
  const h = num(hard);
  if (t == null || h == null || t <= h) return { compact: false, reason: 'below hard limit' };
  if (!spec) return { compact: false, reason: 'no spec attached' };
  const last = (type) => events.reduce((m, e) => (e?.type === type && Date.parse(e.ts) > m ? Date.parse(e.ts) : m), -Infinity);
  const cp = last('checkpoint');
  if (!Number.isFinite(cp)) return { compact: false, reason: 'no checkpoint yet' };
  if (cp <= last('context.compact')) return { compact: false, reason: 'no checkpoint since last compaction' };
  if (now - cp > freshMs) return { compact: false, reason: 'checkpoint is stale' };
  return { compact: true, reason: `context ${fmtTokens(t)} > hard ${fmtTokens(h)}, checkpoint fresh` };
}

const pad = (s, n) => (s.length >= n ? s : s + ' '.repeat(n - s.length));

const rowTone = (st) => (st === 'waiting-user' || st === 'blocked' ? 'warn' : st === 'done' ? 'dim' : st === 'running' ? 'accent' : undefined);
const MAX_SPEC_ROWS = 40;
const specLines = (rows, line) => {
  const t = (x) => (x ? x.id : '-');
  for (const r of rows.slice(0, MAX_SPEC_ROWS)) {
    line(
      `${pad(clip(r.spec, 18), 18)} ${pad(r.status, 12)} ${pad(`${r.progress.done}/${r.progress.total}`, 5)} `
        + `${r.workspace} ${t(r.current)}>${t(r.next)} ${r.duration} ${r.lastActivity}`,
      rowTone(r.status),
    );
  }
  if (rows.length > MAX_SPEC_ROWS) line(`+${rows.length - MAX_SPEC_ROWS} more`, 'dim');
};

export function panelLines(model, columns = 60) {
  const w = Math.max(20, Number(columns) || 60);
  const out = [];
  const line = (text, tone) => out.push({ text: clip(text, w), ...(tone && { tone }) });
  if (!model) { line('CX: loading...', 'dim'); return out; }
  if (model.error) { line(`CX: ${model.error}`, 'error'); return out; }

  if (model.view === 'board') {
    if (model.offline) line('CX app is not running: topics from board.json, no session facts', 'warn');
    out.push(...boardLines(model.board, w));
    return out;
  }

  line(`${model.workspace ? model.workspace.name : 'no workspace'}${model.spec ? ` / ${model.spec.id}` : ''}`, 'title');
  const pr = model.progress;
  if (model.spec && pr) {
    const { done, total } = pr.progress;
    const fill = total ? Math.round((done / total) * 10) : 0;
    line(`${model.spec.status ?? pr.status}  [${'#'.repeat(fill)}${'-'.repeat(10 - fill)}] ${done}/${total}  ${pr.duration.text}`, 'dim');
    const group = (name, items, tone, fmt) => {
      if (!items.length) return;
      line(`${name} (${items.length})`, 'title');
      for (const i of items) line(fmt(i), tone);
    };
    group('Running', pr.running, 'accent', (i) => `${pad(i.id, 6)} ${i.title} ${i.elapsed}${i.model ? ` ${i.model}${i.effort ? `/${i.effort}` : ''}` : ''}`);
    group('Next', pr.next, undefined, (i) => `${pad(i.id, 6)} ${i.title}`);
    group('Blocked', pr.blocked, 'error', (i) => `${pad(i.id, 6)} ${i.title}${i.reason ? ` (${i.reason})` : ''}`);
    group('Done', pr.done, 'dim', (i) => `${pad(i.id, 6)} ${i.title} ${i.duration}`);
  }

  if (model.specs) {
    line('All specs', 'title');
    if (!model.specs.length) line('no specs', 'dim');
    specLines(model.specs, line);
  }

  const c = model.context;
  const ctx = `context ${fmtTokens(c.tokens)}${c.window ? `/${fmtTokens(c.window)}` : ''} (soft ${fmtTokens(c.soft)}, hard ${fmtTokens(c.hard)})`;
  line(ctx, c.level === 'hard' ? 'error' : c.level === 'soft' ? 'warn' : undefined);

  const wins = model.usage.windows.map((x) => `${x.kind.replace('_hour', 'h').replace('_day', 'd')} ${x.remainingPct}% left`).join(', ');
  const low = model.usage.reserve != null && model.usage.windows.some((x) => x.remainingPct < model.usage.reserve * 100);
  line(`usage ${wins || 'unknown'}${model.usage.reserve != null ? `, reserve ${Math.round(model.usage.reserve * 100)}%` : ''}`, low ? 'warn' : undefined);

  const a = model.autopilot;
  line(`autopilot ${a.on ? 'on' : 'off'}${a.on ? (a.continues ? ', driver continues' : `, stops: ${a.reason}`) : ''}`, a.on && !a.continues && model.spec ? 'warn' : undefined);

  if (model.pending.length) {
    line(`Waiting on you (${model.pending.length})`, 'title');
    for (const p of model.pending) line(`${pad(p.kind, 8)} ${p.ref}${p.text ? ` ${p.text}` : ''}`, 'warn');
  }
  return out;
}
