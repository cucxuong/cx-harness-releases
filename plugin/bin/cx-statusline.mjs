import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDirOf } from '../lib/paths.mjs';
import { resolveProject } from '../lib/project.mjs';
import { readSession, updateSession } from '../lib/session.mjs';
import { specInfo } from './cx-state.mjs';

const THROTTLE_MS = 5000;
const MAX = 120;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const k = (n) => `${Math.round(n / 1000)}k`;

export function contextTokens(cw) {
  const u = cw?.current_usage;
  if (u && typeof u === 'object') {
    const t = (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0);
    if (t > 0) return t;
  }
  const pct = num(cw?.used_percentage);
  const win = num(cw?.context_window_size);
  return pct !== null && win ? Math.round((pct / 100) * win) : null;
}

function limit(l) {
  const p = num(l?.used_percentage);
  return p === null ? null : { used_percentage: p, resets_at: l.resets_at ?? null };
}

export function render(input, now = Date.now()) {
  const sid = typeof input.session_id === 'string' ? input.session_id : null;
  const sess = sid ? readSession(sid) : null;
  const ws = resolveProject({ cwd: input.cwd, sessionId: sid })?.name;
  const tokens = contextTokens(input.context_window);
  const window = num(input.context_window?.context_window_size);
  const five = limit(input.rate_limits?.five_hour);
  const seven = limit(input.rate_limits?.seven_day);

  const parts = [ws ? `cx ${ws}` : 'cx'];
  if (sess?.spec && existsSync(sess.spec)) {
    const info = specInfo(sess.spec);
    const short = basename(sess.spec).replace(/^\d{4}-\d{2}-\d{2}-/, '');
    const total = info.rows.length;
    const done = info.rows.filter((r) => /^done/i.test(r.status)).length;
    parts.push(`${short} ${done}/${total}${info.next ? ` next ${info.next}` : ''}`);
  }
  if (tokens !== null) parts.push(`ctx ${k(tokens)}${window ? `/${k(window)}` : ''}`);
  const lim = [five && `5h ${Math.round(five.used_percentage)}%`, seven && `7d ${Math.round(seven.used_percentage)}%`].filter(Boolean);
  if (lim.length) parts.push(lim.join(' '));

  if (sid && (tokens !== null || five || seven)) {
    const last = num(sess?.context?.at) ?? 0;
    if (now - last >= THROTTLE_MS) {
      const patch = {};
      if (tokens !== null) patch.context = { tokens, window, at: now };
      if (five || seven) patch.configDir = configDirOf();
      if (five || seven) {
        patch.limits = { ...(five && { five_hour: five }), ...(seven && { seven_day: seven }) };
        patch.limits_at = now;
      }
      updateSession(sid, patch);
    }
  }
  const line = parts.join(' | ');
  return line.length > MAX ? line.slice(0, MAX - 1) + '~' : line;
}

async function main() {
  let line = 'cx';
  try {
    let raw = '';
    for await (const c of process.stdin) raw += c;
    line = render(JSON.parse(raw));
  } catch { }
  process.stdout.write(line + '\n');
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) await main();
