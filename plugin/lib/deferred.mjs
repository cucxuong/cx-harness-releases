const UNTIL = /\buntil\s+([^\s,;]+?)[).]*(?=[\s,;]|$)/i;
export function deferredWait(r, done, now) {
  const until = UNTIL.exec(r.status)?.[1];
  const at = until ? Date.parse(until) : NaN;
  const depends = r.depends.filter((d) => !done.has(d));
  const met = until ? at <= now && !depends.length : r.depends.length > 0 && !depends.length;
  return {
    met,
    ...(until && !(at <= now) ? { until, ...(Number.isNaN(at) ? { until_invalid: true } : {}) } : {}),
    ...(depends.length ? { depends } : {}),
  };
}
