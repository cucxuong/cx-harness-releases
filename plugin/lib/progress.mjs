export const statusKind = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';
const CLOSED = new Set(['done', 'deferred', 'abandoned', 'skipped']);
const NOT_STARTED = new Set(['open', 'stale', 'pending']);
const isEnd = (e) => e?.type === 'task.end' || e?.type === 'task.done';
const ms = (ts) => {
  const t = Date.parse(ts);
  return Number.isFinite(t) ? t : null;
};
const deps = (d) => (Array.isArray(d) ? d : String(d ?? '').split(/[\s,]+/)).filter((x) => x && x !== '-');
const iso = (t) => (t == null ? null : new Date(t).toISOString());

export function fmtDuration(d) {
  if (d == null || !Number.isFinite(d)) return '-';
  const s = Math.max(0, Math.floor(d / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, '0')}h`;
}

function timeline(events) {
  const by = new Map();
  const get = (id) => by.get(id) ?? by.set(id, { starts: [], ends: [], start: null }).get(id);
  for (const e of events) {
    if (!e?.task) continue;
    const t = ms(e.ts);
    if (t == null) continue;
    if (e.type === 'task.start') {
      const x = get(e.task);
      x.starts.push(t);
      if (!x.start || t >= ms(x.start.ts)) x.start = e;
    } else if (isEnd(e)) get(e.task).ends.push(t);
  }
  return by;
}

function taskDuration(x) {
  if (!x?.ends.length) return { endedAt: null, durationMs: null };
  const end = Math.max(...x.ends);
  const before = x.starts.filter((t) => t <= end);
  return { endedAt: end, durationMs: before.length ? end - Math.max(...before) : null };
}

export function progressModel({ rows = [], events = [], now = 0 } = {}) {
  const at = Number(now);
  const tl = timeline(events);
  const tasks = rows.map((r) => ({ id: r.id, title: r.task ?? '', tier: r.tier ?? '', kind: statusKind(r.status), statusText: r.status || 'pending', depends: deps(r.depends) }));
  const doneIds = new Set(tasks.filter((t) => t.kind === 'done').map((t) => t.id));

  const running = tasks.filter((t) => t.kind === 'running').map((t) => {
    const st = tl.get(t.id)?.start ?? null;
    const startedAt = st ? ms(st.ts) : null;
    const elapsedMs = startedAt == null ? null : Math.max(0, at - startedAt);
    return {
      id: t.id, title: t.title, tier: t.tier, model: st?.model ?? null, effort: st?.effort ?? null, kind: st?.kind ?? null,
      startedAt: iso(startedAt), elapsedMs, elapsed: fmtDuration(elapsedMs),
    };
  });

  const next = tasks.filter((t) => NOT_STARTED.has(t.kind) && t.depends.every((d) => doneIds.has(d)))
    .map((t) => ({ id: t.id, title: t.title, tier: t.tier }));

  const blocked = tasks.filter((t) => t.kind === 'blocked').map((t) => ({
    id: t.id, title: t.title, tier: t.tier, reason: t.statusText.replace(/^blocked[\s:(-]*/i, '').replace(/\)$/, '').trim(),
  }));

  const done = tasks.filter((t) => t.kind === 'done').map((t) => {
    const { endedAt, durationMs } = taskDuration(tl.get(t.id));
    return { id: t.id, title: t.title, tier: t.tier, endedAt: iso(endedAt), durationMs, duration: fmtDuration(durationMs) };
  }).sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''));

  const allStarts = [...tl.values()].flatMap((x) => x.starts);
  const allEnds = [...tl.values()].flatMap((x) => x.ends);
  const first = allStarts.length ? Math.min(...allStarts) : null;
  const stop = running.length ? at : allEnds.length ? Math.max(...allEnds) : null;
  const specMs = first == null || stop == null ? null : Math.max(0, stop - first);

  const stamps = events.map((e) => ms(e?.ts)).filter((t) => t != null);
  const last = stamps.length ? Math.max(...stamps) : null;

  const total = tasks.length;
  let status;
  if (!total) status = 'empty';
  else if (tasks.every((t) => CLOSED.has(t.kind))) status = 'done';
  else if (running.length) status = 'running';
  else if (next.length) status = 'ready';
  else if (blocked.length) status = 'blocked';
  else status = 'waiting';

  return {
    status,
    progress: { done: doneIds.size, total, percent: total ? Math.round((doneIds.size / total) * 100) : 0 },
    running, next, blocked, done,
    duration: { ms: specMs, text: fmtDuration(specMs), startedAt: iso(first) },
    lastActivity: { ts: iso(last), agoMs: last == null ? null : Math.max(0, at - last), ago: last == null ? '-' : fmtDuration(Math.max(0, at - last)) },
  };
}
