export const YES = 0.7;
export const NO = 0.3;

const UNSETTLED = Object.freeze({ label: null, settled: false });
const settle = (label) => ({ label, settled: true });

export function noul(answer) {
  const p = answer?.p;
  if (typeof p !== 'number') return null;
  if (p >= YES) return true;
  if (p <= NO) return false;
  return null;
}

export function intakeLevel(a) {
  const cont = noul(a.continues);
  if (cont === null) return UNSETTLED;
  if (cont) return settle('continue');
  const change = noul(a.asks_change);
  if (change === null) return UNSETTLED;
  if (!change) return settle('L0');
  const cross = noul(a.cross_project);
  if (cross === null) return UNSETTLED;
  if (cross) return settle('L3');
  const feasibility = noul(a.feasibility_unknown);
  if (feasibility === null) return UNSETTLED;
  if (feasibility) return settle('spike');
  const design = noul(a.needs_design);
  if (design === null) return UNSETTLED;
  if (design) return settle('L2');
  const located = noul(a.location_named);
  const multi = noul(a.multi_place);
  if (located === null || multi === null) return UNSETTLED;
  return settle(located && !multi ? 'L1-inline' : 'L1-plan');
}

export function intakeNowait(a) {
  const skip = noul(a.skip_approval);
  if (skip === null) return UNSETTLED;
  return settle(skip ? 'nowait' : 'wait');
}

export function routeTier(a) {
  const [mech, cross, sec, design] = ['mechanical_edit', 'cross_file_reasoning', 'security_sensitive', 'open_design'].map((k) => noul(a[k]));
  if ([mech, cross, sec, design].includes(null)) return UNSETTLED;
  if (sec && design) return settle('max');
  if (sec || design || cross) return settle('deep');
  return settle(mech ? 'lite' : 'std');
}

export function planTdd(a) {
  const [code, unit, ui] = ['changes_program_code', 'unit_testable', 'ui_or_copy_only'].map((k) => noul(a[k]));
  if (code === false || ui === true) return settle('no');
  if (code === true && unit === false) return settle('no');
  if (code === true && unit === true && ui === false) return settle('yes');
  return UNSETTLED;
}

export function taskContext(a) {
  const [live, outcome] = ['needs_live_session', 'depends_on_other_results'].map((k) => noul(a[k]));
  if (live === true || outcome === true) return settle('yes');
  if (live === false && outcome === false) return settle('no');
  return UNSETTLED;
}

export function taskVerdict(a) {
  const [secret, ext, env, fix] = ['missing_secret_or_permission', 'missing_external_dependency', 'environment_error', 'clear_fixable_cause'].map((k) => noul(a[k]));
  if (secret || ext) return settle('blocked');
  if (secret === null || ext === null) return UNSETTLED;
  if (env) return settle('escalate');
  if (env === null) return UNSETTLED;
  if (fix === null) return UNSETTLED;
  return settle(fix ? 'retry' : 'escalate');
}

export function specImpact(a) {
  const v = noul(a.alters_task);
  return v === null ? UNSETTLED : settle(v ? 'affected' : 'unaffected');
}

export function specCritic(a) {
  const v = ['hard_to_undo', 'unconfirmed_assumption', 'simpler_alternative'].map((k) => noul(a[k]));
  if (v.includes(true)) return settle('yes');
  return v.every((x) => x === false) ? settle('no') : UNSETTLED;
}

export function memoryDupe(a) {
  const v = noul(a.duplicates_entry);
  return v === null ? UNSETTLED : settle(v ? 'duplicate' : 'new');
}

export function memoryStale(a) {
  const v = noul(a.still_true);
  return v === null ? UNSETTLED : settle(v ? 'keep' : 'stale');
}

export const LOOP_SETTLE = 0.75;
export function loopCheck(a) {
  const [name, p] = Object.entries(a.verdict?.probs ?? {}).sort((x, y) => y[1] - x[1])[0] ?? [];
  return p >= LOOP_SETTLE ? settle(name) : UNSETTLED;
}

export function specWork(a) {
  const [name, p] = Object.entries(a.kind?.probs ?? {}).sort((x, y) => y[1] - x[1])[0] ?? [];
  return p >= YES ? settle(name) : UNSETTLED;
}

const stub = () => UNSETTLED;

export const RULES = {
  'intake.level': intakeLevel,
  'intake.nowait': intakeNowait,
  'route.tier': routeTier,
  'plan.tdd': planTdd,
  'task.context': taskContext,
  'spec.impact': specImpact,
  'spec.critic': specCritic,
  'task.verdict': taskVerdict,
  'memory.dupe': memoryDupe,
  'memory.stale': memoryStale,
  'review.triage': stub,
  'loop.check': loopCheck,
  'spec.work': specWork,
};
