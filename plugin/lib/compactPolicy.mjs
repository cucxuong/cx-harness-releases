export const samePath = (a, b) => {
  const n = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
};

export function needsMeasure({ tokens, hard, compacting }) {
  if (typeof tokens !== 'number' || compacting) return false;
  if (hard != null && tokens <= hard) return false;
  return true;
}

export function hardDue(measure, sessionId, tokens) {
  return measure?.compact?.compact ? { sessionId, tokens } : null;
}

export function preWaitAction({ cd, spec, waitDue, waitSeen }) {
  if (!cd || waitDue || cd.at === waitSeen) return 'none';
  return samePath(cd.spec, spec) ? 'compact' : 'stale';
}

export function shouldLogModel({ current, st, spec, modelSent }) {
  const known = st?.model?.spec === spec ? st.model.last : null;
  return typeof current === 'string' && current !== '' && current !== known && current !== modelSent;
}
