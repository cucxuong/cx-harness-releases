import { loadEnv } from './env.mjs';
import { loadCatalog, pointMode } from './decide.mjs';
import { offlineResults } from './jev-eval.mjs';
import { listProposals, writeProposal } from './proposals.mjs';

export const REVIEW_MIN_CASES = 20;
export const TURN_ON = { accuracy: 0.9, settle_rate: 0.6 };
export const BACK_TO_SHADOW = 0.85;

const round = (n) => Number(n.toFixed(3));
const envKey = (point) => `CX_JEV_MODE_${point.toUpperCase().replaceAll('.', '_')}`;
const target = (point, vars) => (vars[envKey(point)] ? `env ${envKey(point)}` : `plugin/catalog/decide-points.json ${point}.mode`);
const diffOf = (point, vars, from, to) => (vars[envKey(point)]
  ? ['--- a/.env', '+++ b/.env', '@@ @@', `-${envKey(point)}=${from}`, `+${envKey(point)}=${to}`]
  : ['--- a/plugin/catalog/decide-points.json', '+++ b/plugin/catalog/decide-points.json', `@@ "${point}" @@`, `-    "mode": "${from}",`, `+    "mode": "${to}",`]).join('\n');

export function score(rows) {
  const settled = rows.filter((x) => x.settled);
  return {
    cases: rows.length,
    accuracy: settled.length ? round(settled.filter((x) => x.label === x.truth).length / settled.length) : null,
    settle_rate: rows.length ? round(settled.length / rows.length) : null,
  };
}

function propose(wsPath, point, vars, from, to, s, rows) {
  const why = to === 'on'
    ? `JEV in shadow: accuracy ${s.accuracy} over ${s.cases} labelled cases (at least ${TURN_ON.accuracy}), settle rate ${s.settle_rate} (at least ${TURN_ON.settle_rate})`
    : `JEV on: accuracy ${s.accuracy} over the last ${rows.length} labelled cases, under ${BACK_TO_SHADOW}`;
  return writeProposal(wsPath, {
    title: `Decision point ${point}: ${from} to ${to}`,
    kind: 'setting',
    target: target(point, vars),
    component: 'scripts',
    scope: 'invariant',
    metric: `decision.${point}.settled_share`,
    baseline: String(s.settle_rate ?? 0),
    expected: to === 'on' ? 'higher: JEV settles what the session decided before' : 'lower: the session decides again what JEV got wrong',
    evidence: [why, 'Offline eval of the stored answers (cx-decide eval --offline); no model call.'],
    diff: diffOf(point, vars, from, to),
  });
}

export function reviewDecisions(wsPath, { since = null, env, dry = false } = {}) {
  const vars = env ?? loadEnv({ workspace: wsPath }).values;
  const catalog = loadCatalog();
  const openTargets = new Set(listProposals(wsPath).filter((p) => p.status === 'open').map((p) => p.target));
  const all = Object.entries(catalog).filter(([, spec]) => spec.questions?.length).map(([point, spec]) => ({ point, mode: pointMode(point, spec, vars), rows: offlineResults(point, wsPath) }));
  const labelled = all.reduce((n, p) => n + p.rows.filter((x) => !since || (x.at && x.at > since)).length, 0);
  if (since && !labelled) return { labelled: 0, points: [] };
  const points = [];
  for (const { point, mode, rows } of all) {
    if (rows.length < REVIEW_MIN_CASES || mode === 'off') {
      points.push({ point, mode, cases: rows.length });
      continue;
    }
    const scored = mode === 'on' ? rows.slice(-REVIEW_MIN_CASES) : rows;
    const s = score(scored);
    const to = mode === 'shadow' && s.accuracy >= TURN_ON.accuracy && s.settle_rate >= TURN_ON.settle_rate ? 'on'
      : mode === 'on' && s.accuracy !== null && s.accuracy < BACK_TO_SHADOW ? 'shadow' : null;
    const row = { point, mode, ...s, ...(to && { proposes: to }) };
    if (to && openTargets.has(target(point, vars))) row.open = true;
    else if (to && !dry) row.proposal = propose(wsPath, point, vars, mode, to, s, scored).id;
    points.push(row);
  }
  return { labelled, points };
}

export function reviewNote(r) {
  if (!r.points.length) return 'no decision labelled since the last review';
  const scored = r.points.filter((p) => p.accuracy !== undefined);
  const props = r.points.filter((p) => p.proposal).map((p) => `${p.proposal} ${p.point} to ${p.proposes}`);
  return `${scored.length} point${scored.length === 1 ? '' : 's'} scored`
    + `${scored.length ? ` (${scored.map((p) => `${p.point} ${p.accuracy}/${p.settle_rate} n=${p.cases}`).join(', ')})` : ''}`
    + `${props.length ? `; proposals: ${props.join(', ')}` : ''}`;
}
