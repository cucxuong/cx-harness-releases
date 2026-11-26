export const BOARD_LISTS = ['need', 'running', 'queued', 'done'];

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const ms = (ts) => {
  const t = typeof ts === 'number' ? ts : Date.parse(ts ?? '');
  return Number.isFinite(t) ? t : null;
};
const word = (s) => String(s || '').toLowerCase().split(/[\s:(]/)[0] || 'pending';

export function ticketGlyph(status) {
  const k = word(status);
  if (k === 'running') return 'run';
  if (k === 'done') return 'done';
  if (k === 'failed' || k === 'blocked') return 'err';
  return 'todo';
}

function ticketsOf(t) {
  return (Array.isArray(t.tickets) ? t.tickets : []).map((x) => {
    const glyph = ticketGlyph(x.status);
    return { id: String(x.id ?? ''), title: String(x.title ?? ''), glyph, tier: x.tier || null, tokens: Number(x.tokens) || 0, done: glyph === 'done' };
  });
}

const CLOSED_TICKET = new Set(['done', 'deferred', 'abandoned', 'skipped']);
const MERGE_WAITS = ['user', 'check', 'conflict', 'merge'];
function closedAll(t) {
  const list = Array.isArray(t.tickets) ? t.tickets : [];
  if (!list.length) return Number(t.total) > 0 && Number(t.done) === Number(t.total);
  return list.every((x) => CLOSED_TICKET.has(word(x.status))) && list.some((x) => word(x.status) === 'done');
}

const waitDoes = (w) => ({ kind: w.kind === 'perm' ? 'permission' : 'ask', text: String(w.text ?? '') });

function placeTopic(t, now, doneMs) {
  const tickets = ticketsOf(t);
  const done = tickets.length ? tickets.filter((x) => x.done).length : Number(t.done) || 0;
  const total = tickets.length ? tickets.length : Number(t.total) || 0;
  const at = ms(t.at);
  const row = (list, glyph, does, extra = {}) => ({
    list,
    row: {
      kind: 'topic', id: String(t.id), title: String(t.title || t.id), project: t.project ?? null, glyph, does,
      need: list === 'need', done, total, pct: total > 0 ? Math.round((done * 100) / total) : 0, tickets,
      open: list === 'running', at, session: t.session ?? null, ...extra,
    },
  });
  const life = t.lifecycle;
  if (life === 'archived') return null;
  if (life === 'done' || life === 'abandoned') {
    if (at == null || now - at > doneMs) return null;
    return row('done', 'done', { kind: 'done', at, abandoned: life === 'abandoned' });
  }
  if (t.waiting) return row('need', 'wait', waitDoes(t.waiting), { since: ms(t.waiting.since) });
  if (t.blocked) return row('need', 'err', { kind: 'blocked', text: String(t.blocked) });
  const reason = t.reason?.kind;
  if (t.run) {
    const away = ms(t.away) != null ? { away: ms(t.away) } : {};
    const running = tickets.filter((x) => x.glyph === 'run').map((x) => x.id);
    if (running.length) return row('running', 'run', { kind: 'workers', tickets: running }, away);
    if (life === 'new') return row('running', 'run', { kind: 'writing', what: 'spec' }, away);
    if (life === 'writing') return row('running', 'run', { kind: 'writing', what: 'plan' }, away);
    return row('running', 'run', { kind: 'working' }, away);
  }
  if (t.reopened) return row('need', 'err', { kind: 'gate', text: String(t.reopened) });
  if (total > 0 && closedAll(t)) return row('need', t.mergeWait === 'conflict' ? 'err' : 'wait', { kind: 'merge', wait: MERGE_WAITS.includes(t.mergeWait) ? t.mergeWait : null });
  if (reason === 'questions') return row('need', 'wait', { kind: 'questions', count: Number(t.reason.count) || 0 });
  if (reason === 'spec-approval' || reason === 'plan-approval') return row('need', 'wait', { kind: 'approval', what: reason === 'plan-approval' ? 'plan' : 'spec' });
  if (reason === 'depends') return row('queued', 'todo', { kind: 'depends', topics: Array.isArray(t.reason.specs) ? t.reason.specs.map(String) : [] });
  if (life === 'new') return row('need', 'wait', { kind: 'approval', what: 'spec' });
  if (life === 'ready') return row('queued', 'todo', { kind: 'ready' });
  return row('queued', 'todo', { kind: 'stopped' });
}

const RUN_STATUS = new Set(['in-progress', 'running', 'implementing']);
const END_STATUS = new Set(['done', 'implemented', 'closed']);

export function boardInputFromFiles(files = []) {
  const topics = [];
  const proposals = [];
  for (const f of Array.isArray(files) ? files : []) {
    for (const p of Array.isArray(f?.proposals) ? f.proposals : []) {
      proposals.push({
        id: p.id, title: p.title, project: f.project ?? null, file: p.file ?? null, at: p.at ?? null,
        state: p.state ?? 'open', metric: p.metric ?? null, ...(p.pr ? { pr: p.pr } : {}), ...(p.blocked ? { blocked: p.blocked } : {}),
      });
    }
    for (const t of Array.isArray(f?.board?.topics) ? f.board.topics : []) {
      const status = String(t.status || 'draft');
      const tickets = Array.isArray(t.tickets) ? t.tickets : [];
      const blocked = tickets.find((x) => ticketGlyph(x.status) === 'err');
      topics.push({
        id: t.id,
        title: t.title,
        project: f.project ?? null,
        lifecycle: t.archived ? 'archived' : status === 'abandoned' ? 'abandoned' : END_STATUS.has(status) ? 'done' : RUN_STATUS.has(status) ? 'executing' : status === 'planned' ? 'ready' : 'writing',
        run: false,
        waiting: null,
        blocked: blocked ? `${blocked.id} ${blocked.status}` : null,
        reopened: t.reopened ? String(t.reopened) : null,
        mergeWait: t.merge_wait ? String(t.merge_wait) : null,
        reason: null,
        at: tickets.map((x) => x.ended).filter(Boolean).sort().at(-1) ?? null,
        done: 0,
        total: 0,
        tickets,
        session: t.owner ?? null,
      });
    }
  }
  return { topics, sessions: [], asks: [], proposals };
}

function placeSession(s) {
  const base = { kind: 'session', id: String(s.id), title: String(s.title || s.id), project: s.project ?? null, at: ms(s.at) };
  if (s.status === 'waiting' && s.waiting) return { list: 'need', row: { ...base, glyph: 'wait', does: waitDoes(s.waiting), need: true, since: ms(s.waiting.since) } };
  if (s.status === 'running') {
    return {
      list: 'running',
      row: { ...base, glyph: 'run', does: { kind: 'session', doing: s.doing ? String(s.doing) : null }, need: false, ...(ms(s.away) != null && { away: ms(s.away) }) },
    };
  }
  return null;
}

export function boardModel(input = {}, { now = Date.now(), doneWithinDays = 7, askWithinHours = 24 } = {}) {
  const at = Number(now);
  const by = { need: [], running: [], queued: [], done: [] };
  const put = (p) => { if (p) by[p.list].push(p.row); };
  for (const a of Array.isArray(input.asks) ? input.asks : []) {
    const t = ms(a.at);
    if (t != null && at - t > askWithinHours * HOUR) continue;
    by.need.push({ kind: 'ask', id: String(a.id), title: String(a.title || ''), project: null, glyph: 'wait', does: { kind: 'project', text: String(a.question ?? '') }, need: true, since: t, at: t });
  }
  for (const p of Array.isArray(input.proposals) ? input.proposals : []) {
    const t = ms(p.at);
    const worse = p.state === 'regressed' || p.state === 'revert';
    const row = { kind: 'proposal', id: `${p.project ?? ''}/${p.id}`, proposal: String(p.id), title: String(p.title || p.id), project: p.project ?? null };
    if (p.state === 'revert') {
      const does = { kind: 'revert', metric: String(p.metric || ''), pr: String(p.pr || ''), ...(p.blocked ? { blocked: String(p.blocked) } : {}) };
      if (p.blocked) by.need.push({ ...row, glyph: 'err', does, need: true, since: t, at: t });
      else by.running.push({ ...row, glyph: 'run', does, need: false, at: t });
      continue;
    }
    by.need.push({ ...row, glyph: worse ? 'err' : 'wait', does: worse ? { kind: 'regressed', metric: String(p.metric || '') } : { kind: 'proposal' }, need: true, since: t, at: t });
  }
  for (const t of Array.isArray(input.topics) ? input.topics : []) put(placeTopic(t, at, doneWithinDays * DAY));
  for (const s of Array.isArray(input.sessions) ? input.sessions : []) put(placeSession(s));
  const big = Number.MAX_SAFE_INTEGER;
  by.need.sort((a, b) => (a.since ?? big) - (b.since ?? big));
  by.running.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  by.done.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const lists = BOARD_LISTS.map((key) => ({ key, rows: by[key] }));
  return { lists, counts: Object.fromEntries(lists.map((l) => [l.key, l.rows.length])) };
}


const LIST_NAME = { need: 'Needs you', running: 'Running', queued: 'Waiting to run', done: 'Done lately' };
const MARK = { wait: '?', run: '*', todo: '-', done: 'v', err: '!' };
const TONE = { need: 'warn', running: 'accent', queued: undefined, done: 'dim' };
const clip = (s, n) => (n <= 0 ? '' : s.length > n ? s.slice(0, Math.max(0, n - 1)) + '~' : s);
const pad = (s, n) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const tokens = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function doesText(d) {
  if (!d) return '';
  switch (d.kind) {
    case 'ask': return `asks: ${d.text}`;
    case 'permission': return `wants to run: ${d.text}`;
    case 'project': return `super agent asks: ${d.text}`;
    case 'questions': return `${d.count} open question${d.count === 1 ? '' : 's'}`;
    case 'approval': return `${d.what} waits for your approval`;
    case 'proposal': return 'proposal to change the harness, waits for your approval';
    case 'revert': return `applied, then ${d.metric || 'its metric'} got worse: ${d.pr ? `pull request ${d.pr}` : 'a pull request'} reverts it, `
      + `${d.blocked ? `not merged: ${d.blocked}` : 'merged once its check is green'}`;
    case 'regressed': return `applied, then ${d.metric || 'its metric'} got worse: revert with cx-evolve watch, or keep it`;
    case 'blocked': return `blocked: ${d.text}`;
    case 'workers': return `${d.tickets.length} worker${d.tickets.length === 1 ? '' : 's'} on ${d.tickets.join(', ')}`;
    case 'writing': return `writing the ${d.what}`;
    case 'working': return 'working';
    case 'session': return d.doing ? `session: ${d.doing}` : 'session with no ticket';
    case 'depends': return `waits for ${d.topics.join(', ') || 'another topic'}`;
    case 'merge':
      if (d.wait === 'user') return 'every ticket closed, the merge waits for your word';
      if (d.wait === 'check') return 'every ticket closed, the merge waits for its check; resume its session to merge';
      if (d.wait === 'conflict') return 'every ticket closed, its pull request conflicts with the base';
      if (d.wait === 'merge') return 'every ticket closed, waits for another merge of the repo';
      return 'every ticket closed, waits for its merge';
    case 'gate': return `reopened: ${d.text}`;
    case 'ready': return 'ready to run';
    case 'stopped': return 'stopped, waits to go on';
    case 'done': return d.abandoned ? 'abandoned' : 'done';
    default: return '';
  }
}

export function boardLines(model, columns = 60) {
  const w = Math.max(20, Number(columns) || 60);
  const out = [];
  const line = (text, tone) => out.push({ text: clip(text, w), ...(tone && { tone }) });
  const c = model?.counts ?? {};
  line(`Board: ${c.need ?? 0} need you, ${c.running ?? 0} running, ${c.queued ?? 0} waiting, ${c.done ?? 0} done`, 'title');
  for (const l of model?.lists ?? []) {
    if (!l.rows.length) continue;
    line(`${LIST_NAME[l.key]} (${l.rows.length})`, 'title');
    for (const r of l.rows) {
      const tail = `${r.project ? ` ${r.project}` : ''}${r.kind === 'topic' ? ` ${r.done}/${r.total}` : ''}`;
      const title = r.kind === 'proposal' ? `${r.proposal} ${r.title}` : r.title;
      line(` ${MARK[r.glyph] ?? '-'} ${pad(clip(title, w - 3 - tail.length), Math.max(0, w - 3 - tail.length))}${tail}`, TONE[l.key]);
      const says = r.away != null ? `on its own, user away: ${doesText(r.does)}` : doesText(r.does);
      if (says && (r.need || l.key === 'running')) line(`   ${says}`, r.need ? 'warn' : 'dim');
      if (l.key !== 'running' || r.kind !== 'topic') continue;
      for (const t of r.tickets) {
        const end = t.done ? (t.tokens ? ` ${tokens(t.tokens)}` : '') : t.tier ? ` ${t.tier}` : '';
        const head = `   ${MARK[t.glyph] ?? '-'} ${t.id} `;
        line(`${head}${clip(t.title, w - head.length - end.length)}${end}`, t.done ? 'dim' : undefined);
      }
    }
  }
  return out;
}
