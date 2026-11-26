export const FORK_MAX_CTX = 60000;
export const FORK_MAX_BUDGET = 40000;
export const COORD_MODEL = 'sonnet';
export const BANDS = ['green', 'yellow', 'red'];

const family = (m) => {
  const s = String(m ?? '').toLowerCase();
  return /opus|sonnet|haiku/.exec(s)?.[0] ?? s;
};
const num = (v) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(k)?\s*$/i.exec(String(v ?? ''));
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null;
};
const disjoint = (group) => {
  const seen = new Set();
  for (const f of group.flatMap((t) => [...new Set(t.files ?? [])]).filter((f) => !/^\(new\)$/i.test(f))) {
    if (seen.has(f)) return false;
    seen.add(f);
  }
  return true;
};

export function workerKind(task, { level, tierModel, tierEffort, coordModel, coordCtx, group = [task], env = {} } = {}) {
  if (task.tier === 'inline' || level === 'L1-inline') {
    return { kind: 'inline', reason: `rule 1: ${task.tier === 'inline' ? 'tier inline' : 'level L1-inline'}, coordinator does it` };
  }
  if (/^coordinator$/i.test(task.ctx ?? '')) {
    const maxCtx = num(env.CX_FORK_MAX_CTX) ?? FORK_MAX_CTX;
    const maxBudget = num(env.CX_FORK_MAX_BUDGET) ?? FORK_MAX_BUDGET;
    const c = num(coordCtx);
    const b = num(task.budget);
    const why = [];
    if (!coordModel || family(coordModel) !== family(tierModel)) why.push(`tier model ${tierModel ?? 'none'} != coordinator ${coordModel ?? 'unknown'}`);
    if (c === null || c > maxCtx) why.push(`coordinator ctx ${c ?? 'unknown'} > ${maxCtx}`);
    if (b === null || b > maxBudget) why.push(`budget ${b ?? 'unknown'} > ${maxBudget}`);
    if (!why.length) return { kind: 'fork', reason: `rule 2: Ctx coordinator, same model ${family(tierModel)}, ctx ${c} <= ${maxCtx}, budget ${b} <= ${maxBudget}` };
    return { kind: 'agent', ctx_file: true, reason: `rule 3: Ctx coordinator, no fork (${why.join('; ')}); write facts to ctx_file first` };
  }
  if (task.tier === 'lite' && group.length > 1 && group.every((t) => t.tier === 'lite') && disjoint(group)) {
    return { kind: 'agent', batch: true, reason: `rule 4: ${group.length} trivial lite tasks, no shared files: one batched agent` };
  }
  return { kind: 'agent', reason: `rule 5: agent ${tierModel ?? '?'}/${tierEffort ?? '?'} for tier ${task.tier}` };
}

export function bandLimit(band, maxWorkers) {
  const b = BANDS.includes(band) ? band : 'green';
  const max = Math.max(1, Number(maxWorkers) || 3);
  return { band: b, workers: max };
}

export function maxTier(tier, { hard = false, failedBefore = false, taskKind, signals } = {}) {
  if (tier !== 'max') return { tier };
  if (!(hard || failedBefore)) return { tier: 'max' };
  const gain = Number(signals?.fable_gain_by_kind?.[taskKind]) > 0;
  return { tier: 'fable', model: 'fable', effort: gain ? 'xhigh' : 'high' };
}

export function coordinatorFor({ unattended = false, env = {} } = {}) {
  if (!unattended) return { kind: 'session', reason: 'user present: live session coordinates' };
  return { kind: 'headless', model: env.CX_COORD_MODEL || COORD_MODEL, effort: 'medium', reason: 'unattended spec: headless coordinator, orchestration does not need opus' };
}
