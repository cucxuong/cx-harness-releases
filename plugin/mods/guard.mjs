import { GUARD_RULES } from './guard-rules.generated.js';

const RULES = [];
for (const r of GUARD_RULES) {
  try { RULES.push({ ...r, rx: new RegExp(r.re, r.flags) }); } catch { }
}

const SPLIT = /\r?\n|&&|\|\||[;|&]/;
const ENV_PREFIX = /^(?:[A-Za-z_]\w*=\S*\s+)+/;
const MAX_TOASTS = 5;

let off;
let since = new Date().toISOString();
const seen = new Set();
let busy = false;
let mode;

async function isOff($) {
  if (off === undefined) {
    try { off = (await $.env.get('CX_MOD')) === 'off'; } catch { off = false; }
  }
  return off;
}

export function guardHits(command) {
  const hits = [];
  for (const raw of String(command ?? '').split(SPLIT)) {
    const text = raw.trim().replace(ENV_PREFIX, '');
    if (!text) continue;
    for (const r of RULES) {
      if (r.rx.test(text) && !hits.some((h) => h.id === r.id)) hits.push(r);
    }
  }
  return hits;
}

export function guardReason(hits) {
  return `cx guard: ${hits.map((h) => `${h.category} [${h.id}] ${h.why}`).join('; ')}. Guarded action, waits for you (GUARD-R1).`;
}

async function toasts($) {
  if (busy) return;
  busy = true;
  try {
    const [sessionId, cwd] = await Promise.all([$.session.id(), $.session.cwd()]);
    const r = await $.process.run(['node', `${$.plugin.root}/mods/panel-data.mjs`, 'notify'], {
      stdin: JSON.stringify({ sessionId, cwd, since }), timeoutMs: 20000,
    });
    const out = JSON.parse(r.stdout);
    let n = 0;
    for (const t of out?.toasts ?? []) {
      if (!t?.id || seen.has(t.id)) continue;
      seen.add(t.id);
      if (n++ < MAX_TOASTS) $.ui.toast(String(t.text));
    }
  } finally {
    busy = false;
  }
}

async function track($, e, next) {
  try { if (typeof e?.permission_mode === 'string') mode = e.permission_mode; } catch { }
  return next(e);
}

export function register(on) {
  on('classic.UserPromptSubmit', track);
  on('classic.SessionStart', track);

  on('tool.check', async ($, e, next) => {
    if (mode === 'bypassPermissions') return next(e);
    try {
      if ((e.tool === 'Bash' || e.tool === 'PowerShell') && !(await isOff($))) {
        const hits = guardHits(e.input?.command);
        if (hits.length) {
          const below = await next(e);
          if (below?.decision === 'deny') return below;
          return { decision: 'ask', reason: guardReason(hits), decider: 'person' };
        }
      }
    } catch { }
    return next(e);
  });

  on('turn.complete', {}, async ($, e, next) => {
    const r = await next(e);
    try { if (e?.agentId === undefined && !(await isOff($))) await toasts($); } catch { }
    return r;
  });
}
