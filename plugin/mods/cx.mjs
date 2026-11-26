import { PANE_ID, fmtTokens, panelLines } from '../lib/panel.mjs';
import { needsMeasure, hardDue, preWaitAction, shouldLogModel } from '../lib/compactPolicy.mjs';

const TITLE = 'CX';
const REFRESH_MS = 15000;
const MIN_GAP_MS = 3000;
const WAIT_MAX_MS = 2 * 60 * 1000;
const COMPACT_NOTE = 'CX harness: keep the attached spec, the current task and open decisions; handoff.md is re-injected after compaction.';

let off;
let model = null;
let view = 'session';
let timer = null;
let busy = null;
let lastAt = 0;
let hard = null;
let compacting = false;
let opening = false;
let waitSince = 0;
let waiting = false;

async function isOff($) {
  if (off === undefined) {
    try { off = (await $.env.get('CX_MOD')) === 'off'; } catch { off = false; }
  }
  return off;
}

async function helper($, cmd, input) {
  const r = await $.process.run(['node', `${$.plugin.root}/mods/panel-data.mjs`, cmd], {
    stdin: JSON.stringify(input ?? {}), timeoutMs: 20000,
  });
  return JSON.parse(r.stdout);
}

async function liveInput($) {
  const [sessionId, cwd, usage] = await Promise.all([$.session.id(), $.session.cwd(), $.session.usage()]);
  return { sessionId, cwd, context: { tokens: usage?.context?.tokens, window: usage?.context?.window }, rateLimits: usage?.rateLimits ?? [] };
}

async function isOpen($) {
  return (await $.ui.panes()).some((p) => p.id === PANE_ID);
}

function redraw($) {
  try { $.ui.invalidate('ui.render'); } catch { }
}

function refresh($, force) {
  if (busy) return busy;
  if (!force && Date.now() - lastAt < MIN_GAP_MS) return Promise.resolve();
  busy = (async () => {
    try {
      const input = await liveInput($);
      const m = await helper($, view === 'watch' ? 'watch' : 'session', input);
      if (m?.context?.hard != null) hard = m.context.hard;
      model = m;
    } catch (err) {
      model = { error: String(err?.message ?? err) };
    } finally {
      lastAt = Date.now();
      busy = null;
      redraw($);
    }
  })();
  return busy;
}

async function tryOpen($) {
  if (!waiting || opening) return false;
  if (Date.now() - waitSince > WAIT_MAX_MS) {
    waiting = false;
    try { $.ui.log('cx: CX panel gave up waiting for a surface; run /cx-panel again', { to: 'transcript' }); } catch { }
    return false;
  }
  opening = true;
  try {
    const opened = await $.ui.open({ id: PANE_ID, title: TITLE });
    if (!waiting) {
      if (opened.isPlaced) await $.ui.close({ id: PANE_ID });
      return false;
    }
    if (!opened.isPlaced) return false;
    waiting = false;
    void refresh($, true);
    return true;
  } catch {
    waiting = false;
    return false;
  } finally {
    opening = false;
  }
}

function startTimer($) {
  if (timer) return;
  timer = $.clock.every(REFRESH_MS, () => {
    void (async () => {
      try {
        if (waiting) await tryOpen($);
        else if (await isOpen($)) await refresh($, false);
        else stopTimer();
      } catch { stopTimer(); }
    })();
  });
}

function stopTimer() {
  try { timer?.cancel(); } catch { }
  timer = null;
}

let homes = null;
async function stateHomes($) {
  if (!homes) {
    const set = await $.env.get('CX_HOME');
    const user = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '';
    homes = set ? [set] : [`${user}/.cx-super`, `${user}/.cx-harness`];
  }
  return homes;
}

async function readState($) {
  try {
    const sid = await $.session.id();
    for (const home of await stateHomes($)) {
      let raw;
      try { raw = await $.fs.read(`${home}/state/sessions/${sid}.json`); } catch { continue; }
      return { sid, st: JSON.parse(raw) };
    }
  } catch { }
  return null;
}

const specOf = (r) => (typeof r?.st?.spec === 'string' && r.st.spec.length > 0 ? r.st.spec : null);

async function hasSpec($) {
  return specOf(await readState($)) !== null;
}

let due = null;
let waitDue = null;
let waitSeen = null;
let modelSent = null;

const stateCli = ($, args) => $.process.run(['node', `${$.plugin.root}/bin/cx-state.mjs`, ...args], { timeoutMs: 20000 });

async function onMainTurn($) {
  if (await isOff($)) return;
  const r = await readState($);
  const spec = specOf(r);
  if (!spec) return;
  try {
    const m = await $.session.model();
    if (shouldLogModel({ current: m, st: r.st, spec, modelSent })) {
      const res = await stateCli($, ['model', '--session', r.sid, '--model', m]);
      if (res?.exitCode === 0) modelSent = m;
    }
  } catch { }
  const cd = r.st.compact_due;
  const action = preWaitAction({ cd, spec, waitDue, waitSeen });
  if (action === 'none') return;
  if (action === 'stale') {
    waitSeen = cd.at;
    try { await stateCli($, ['wait', '--session', r.sid, '--clear']); } catch { }
    return;
  }
  if ((await $.session.surfaces()).length === 0) return;
  waitSeen = cd.at;
  waitDue = { sessionId: r.sid, tokens: cd.tokens };
  try { await stateCli($, ['wait', '--session', r.sid, '--clear']); } catch { }
}

function scheduleCompact($) {
  if ((!due && !waitDue) || compacting) return;
  compacting = true;
  $.clock.after(1000, () => {
    void (async () => {
      const job = due ?? waitDue;
      const { sessionId, tokens } = job ?? {};
      let result = 'error';
      let reason;
      try {
        const r = await $.session.compact({ instructions: COMPACT_NOTE });
        result = r && 'skip' in r && r.skip ? 'skip' : 'done';
        if (result === 'skip') reason = typeof r.skip === 'string' ? r.skip : JSON.stringify(r.skip);
        else if (job === waitDue) reason = 'pre-wait';
        due = null;
        waitDue = null;
      } catch (err) {
        reason = String(err?.message ?? err);
      }
      try {
        $.ui.log(`cx: compaction at ${fmtTokens(tokens)} tokens: ${result}${reason ? ` (${reason})` : ''}`, { to: result === 'error' ? 'debug' : 'transcript' });
        if (result !== 'error') await helper($, 'compacted', { sessionId, tokens, result, reason });
      } catch { }
      compacting = false;
    })();
  });
}

async function onMeasure($, e) {
  if (await isOff($)) return;
  if (waiting) await tryOpen($);
  else if (await isOpen($)) void refresh($, false);
  const tokens = e?.context?.tokens;
  if (!needsMeasure({ tokens, hard, compacting })) return;
  if (!(await hasSpec($))) return;
  if ((await $.session.surfaces()).length === 0) return;
  const input = await liveInput($);
  input.context.tokens = tokens;
  const m = await helper($, 'session', input);
  if (m?.context?.hard != null) hard = m.context.hard;
  due = hardDue(m, input.sessionId, tokens);
}

const TONE = {
  title: { bold: true },
  dim: { dimColor: true },
  accent: { color: 'suggestion' },
  warn: { color: 'warning' },
  error: { color: 'error' },
};

export function register(on) {
  on('session.start', async ($, e, next) => {
    try {
      if (!(await isOff($))) {
        await $.command.register({ name: 'cx-panel', description: 'Toggle the CX panel (all: the board of every topic; session: this session)', argumentHint: '[all|session]' });
      }
    } catch { }
    return next(e);
  });

  on('command.run', { command: 'cx-panel' }, async ($, e) => {
    try {
      if (await isOff($)) return { text: 'CX mod is off (CX_MOD=off).' };
      const arg = String(e.args ?? '').trim().toLowerCase();
      if (arg === 'all' || arg === 'watch') view = 'watch';
      else if (arg === 'session') view = 'session';
      if (!arg && (waiting || (await isOpen($)))) {
        waiting = false;
        stopTimer();
        if (await isOpen($)) await $.ui.close({ id: PANE_ID });
        return { text: 'CX panel closed.' };
      }
      model = null;
      const opened = await $.ui.open({ id: PANE_ID, title: TITLE });
      waiting = !opened.isPlaced;
      if (waiting) waitSince = Date.now();
      startTimer($);
      if (opened.isPlaced) void refresh($, true);
      return { text: opened.isPlaced ? 'CX panel open.' : `CX panel waits: ${opened.reason}` };
    } catch (err) {
      return { text: `CX panel: ${err?.message ?? err}` };
    }
  });

  on('session.measure', async ($, e, next) => {
    try { await onMeasure($, e); } catch { }
    return next(e);
  });

  on('turn.complete', async ($, e, next) => {
    const r = await next(e);
    if (e?.agentId === undefined) {
      try { await onMainTurn($); } catch { }
      try { scheduleCompact($); } catch { }
    }
    return r;
  });

  on('ui.render', { component: 'Pane', requestId: 'cx' }, async ($, e, next) => {
    try {
      if (await isOff($)) return next(e);
      const { Box, Text, Button } = $.ui.resolve(e);
      if (!model && !busy) void refresh($, true);
      startTimer($);
      const other = view === 'watch' ? 'session' : 'watch';
      const lines = panelLines(model, e.props?.bodyColumns ?? 60);
      return h(Box, { flexDirection: 'column' },
        h(Box, { flexDirection: 'row', gap: 1 },
          h(Button, { key: 'view', label: other === 'watch' ? 'All topics' : 'This session', onPress: () => { view = other; model = null; void refresh($, true); } }),
          h(Button, { key: 'refresh', label: 'Refresh', onPress: () => { void refresh($, true); } })),
        ...lines.map((l) => h(Text, TONE[l.tone] ?? {}, l.text)));
    } catch {
      return next(e);
    }
  });
}
