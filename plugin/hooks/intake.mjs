import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideMany } from '../lib/decide.mjs';
import { readSession } from '../lib/project.mjs';
import { updateSession } from '../lib/session.mjs';
import { append } from '../lib/ledger.mjs';
import { cxHome } from '../lib/paths.mjs';
import { awayLine, awayState, readMachineAway } from '../lib/away.mjs';

const MAX = 600;
const FLOW = {
  L0: 'L0: answer or do it now.',
  'L1-inline': 'L1-inline: do it now with the todo list. Evidence of its kind: optimize measures before and after, bugfix runs a failing test first. '
    + 'One cx:cx-reviewer on the diff. Then cx-exec log-inline --cmd <c> --exit <n> --work <kind> (optimize: --measure "<m>: <before> -> <after>", bugfix: --red-exit <n>). No spec folder.',
  'L1-plan': 'L1-plan: cx-spec new --level L1 (R0.<m> lines, no interview), then a plan that auto-approves on timeout, then execute.',
  L2: 'L2: spec, then plan, then execute.',
  L3: 'L3: several specs, each spec-plan-execute.',
  spike: 'spike: shape or feasibility unknown, prototype in a throwaway worktree, then /cx:spec from the findings.',
  continue: 'continue: resume the running spec.',
};
const NOWAIT = 'Skip spec approval only if the user said not to wait.';

const INLINE =
  '[cx intake] Pick the lightest level. ' +
  'L0 question/chat. L1-inline known approach at named places, perf and bug fixes too. L1-plan small, place unclear. ' +
  'L2 only if an open API, data or behaviour choice needs the user. L3 spans repos. spike feasibility unknown. continue = reply to running work. ' +
  'Flows: L1-inline do it now, evidence of its kind, one cx:cx-reviewer, cx-exec log-inline; L1-plan cx-spec new --level L1; L2 spec, plan, execute; ' +
  'L3 several specs; spike prototype, then /cx:spec; continue resume running spec.';

export function workInProgress(sessionId) {
  const spec = sessionId && readSession(sessionId)?.spec;
  return spec ? `Spec "${basename(spec)}" is attached to this session.` : 'Nothing is running in this session.';
}

export function buildContext(level, nowait, state = {}) {
  const standing = awayLine(state);
  if (level.pending || !level.settled) return `${INLINE} ${standing || NOWAIT}`.slice(0, MAX);
  const nw = standing || (nowait?.settled && nowait.label === 'nowait'
    ? 'User said not to wait: skip spec approval.'
    : nowait?.pending ? NOWAIT : 'Wait for spec approval.');
  return `[cx intake] ${FLOW[level.label] ?? level.label} ${nw}`.slice(0, MAX);
}

export function noteUser(sessionId, nowait, now = new Date().toISOString()) {
  if (!sessionId) return {};
  const cur = awayState(sessionId);
  const patch = {};
  if (cur.away) patch.away = null;
  if (nowait?.settled && nowait.label === 'nowait' && !cur.nowait) patch.nowait = now;
  if (Object.keys(patch).length) updateSession(sessionId, patch);
  return { away: null, nowait: patch.nowait ?? cur.nowait };
}

async function main() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const { prompt, cwd, session_id: sessionId, permission_mode: mode } = JSON.parse(raw);
  try {
    const patch = {};
    if (sessionId && typeof mode === 'string' && readSession(sessionId)?.mode !== mode) patch.mode = mode;
    if (sessionId && readMachineAway()) patch.lastUserAt = new Date().toISOString();
    if (Object.keys(patch).length) updateSession(sessionId, patch);
  } catch {}
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.trimStart().startsWith('/')) return;
  const r = await decideMany({
    points: ['intake.level', 'intake.nowait'],
    input: { message: prompt, work_in_progress: workInProgress(sessionId) },
    inSession: true, cwd, sessionId,
  });
  let state = {};
  try { state = noteUser(sessionId, r['intake.nowait']); } catch {}
  const additionalContext = buildContext(r['intake.level'], r['intake.nowait'], state);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const t0 = Date.now();
  try {
    await main();
  } catch (e) {
    try {
      append(join(cxHome(), 'ledger', 'hook-errors.jsonl'), {
        hook: 'intake', error: String(e?.message ?? e), latencyMs: Date.now() - t0,
      });
    } catch {}
  }
  process.exit(0);
}
