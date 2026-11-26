import { statSync } from 'node:fs';
import { listProposals } from './proposals.mjs';
import { signals } from './signals.mjs';
import { loadEnv } from './env.mjs';
import { notify } from './notify.mjs';

const MAX = 15;
const GROUPS = ['applied', 'reverted', 'held', 'open'];
const L = {
  vi: {
    title: (n, d) => `CX evolve: tổng kết ${d} ngày (workspace ${n})`,
    applied: 'Đã applied', reverted: 'Đã reverted', held: 'Đang held', open: 'Đang open', none: 'không có',
    more: (n) => `... và ${n} proposal khác`,
  },
  en: {
    title: (n, d) => `CX evolve: ${d}-day digest (workspace ${n})`,
    applied: 'Applied', reverted: 'Reverted', held: 'Held', open: 'Open', none: 'none',
    more: (n) => `... and ${n} more proposals`,
  },
};

const when = (p) => Date.parse(p.status === 'applied' && p.applied_at ? p.applied_at : statSync(p.file).mtime);

export function digest(wsPath, wsName, { days = 7, now = Date.now(), lang, notifyDeps } = {}) {
  const env = loadEnv({ workspace: wsPath }).values;
  const t = L[String(lang ?? env.CX_USER_LANG ?? 'vi').toLowerCase().startsWith('en') ? 'en' : 'vi'];
  const since = new Date(now - days * 864e5).toISOString();
  const recent = listProposals(wsPath).filter((p) => when(p) >= Date.parse(since));
  const s = signals(wsPath, { since });
  const rows = Object.values(s.tokens_per_task_by_tier);
  const tasks = rows.reduce((a, r) => a + r.tasks, 0);
  const tail = [`Signals: ${s.events} events, ${s.retries} retries, ${s.escalations} escalations, ${s.user_overrides} user overrides, ${s.stalls} stalls`];
  if (tasks) tail.push(`Tokens/task: ${Math.round(rows.reduce((a, r) => a + r.total_tokens, 0) / tasks)}`);

  const head = [t.title(wsName, days)];
  const room = MAX - head.length - tail.length - GROUPS.length - 1;
  let left = Math.max(0, room);
  let hidden = 0;
  const body = [];
  for (const g of GROUPS) {
    const ps = recent.filter((p) => p.status === g);
    body.push(`${t[g]} (${ps.length})${ps.length ? '' : `: ${t.none}`}`);
    const take = ps.slice(0, left);
    left -= take.length;
    hidden += ps.length - take.length;
    for (const p of take) body.push(`- ${p.id} [${p.kind}] ${String(p.title ?? p.target ?? '').slice(0, 70)}`);
  }
  if (hidden) body.push(t.more(hidden));
  const text = [...head, ...body, ...tail].slice(0, MAX).join('\n');
  const n = notify('evolve.digest', { title: head[0], body: text, workspace: wsPath }, notifyDeps);
  return { text, lines: text.split('\n').length, counts: Object.fromEntries(GROUPS.map((g) => [g, recent.filter((p) => p.status === g).length])), notified: !!n.ledger };
}
