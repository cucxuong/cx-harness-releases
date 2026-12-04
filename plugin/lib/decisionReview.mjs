import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from './env.mjs';
import { loadCatalog, pointMode } from './decide.mjs';
import { offlineResults } from './jev-eval.mjs';
import { listProposals, writeProposal } from './proposals.mjs';

export const REVIEW_MIN_CASES = 20;
export const TURN_ON = { accuracy: 0.9, settle_rate: 0.6 };
export const BACK_TO_SHADOW = 0.85;

const round = (n) => Number(n.toFixed(3));
const envKey = (point) => `CX_JEV_MODE_${point.toUpperCase().replaceAll('.', '_')}`;
const target = (point) => `env ${envKey(point)}`;

export function envDiff(wsPath, key, value) {
  const file = join(wsPath, '.env');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const a = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const at = a.findLastIndex((l) => l.startsWith(`${key}=`));
  const line = `${key}=${value}`;
  const b = at >= 0 ? a.map((l, i) => (i === at ? line : l)) : [...a, line];
  const open = a.length > 0 && !before.endsWith('\n');
  const body = [];
  a.forEach((l, i) => {
    const last = i === a.length - 1;
    if (i === at || (open && last)) {
      body.push(`-${l}`);
      if (open && last) body.push('\\ No newline at end of file');
      if (i === at) body.push(`+${line}`);
      else body.push(`+${l}`);
    } else body.push(` ${l}`);
  });
  if (at < 0) body.push(`+${line}`);
  return [
    existsSync(file) ? '--- a/.env' : '--- /dev/null',
    '+++ b/.env',
    `@@ -${a.length ? `1,${a.length}` : '0,0'} +1,${b.length} @@`,
    ...body,
  ].join('\n');
}

export function score(rows) {
  const settled = rows.filter((x) => x.settled);
  return {
    cases: rows.length,
    accuracy: settled.length ? round(settled.filter((x) => x.label === x.truth).length / settled.length) : null,
    settle_rate: rows.length ? round(settled.length / rows.length) : null,
  };
}

function propose(wsPath, point, from, to, s, rows) {
  const why = to === 'on'
    ? `JEV in shadow: accuracy ${s.accuracy} over ${s.cases} labelled cases (at least ${TURN_ON.accuracy}), settle rate ${s.settle_rate} (at least ${TURN_ON.settle_rate})`
    : `JEV on: accuracy ${s.accuracy} over the last ${rows.length} labelled cases, under ${BACK_TO_SHADOW}`;
  return writeProposal(wsPath, {
    title: `Decision point ${point}: ${from} to ${to}`,
    kind: 'setting',
    target: target(point),
    repo: wsPath,
    component: 'scripts',
    scope: 'invariant',
    metric: `decision.${point}.settled_share`,
    baseline: String(s.settle_rate ?? 0),
    expected: to === 'on' ? 'higher: JEV settles what the session decided before' : 'lower: the session decides again what JEV got wrong',
    evidence: [why, 'Offline eval of the stored answers (cx-decide eval --offline); no model call.'],
    diff: envDiff(wsPath, envKey(point), to),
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
    if (to && openTargets.has(target(point))) row.open = true;
    else if (to && !dry) row.proposal = propose(wsPath, point, mode, to, s, scored).id;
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
