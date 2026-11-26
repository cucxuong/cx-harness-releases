import { costUnits, totalTokens } from './usage.mjs';

const FIELDS = ['usage', 'raw', 'cost', 'calls', 'peak_context'];
const has = (e) => e && (e.usage != null || Number.isFinite(Number(e.cost)) && e.cost !== null);

export function usageIndex(events) {
  const idx = new Map();
  for (const e of events) {
    if (e?.type !== 'task.usage' || e.ref == null) continue;
    idx.set(e.ref, e);
  }
  return idx;
}

export function closingUsage(e, index) {
  const src = (e?.id != null && index?.get(e.id)) || e;
  if (!has(src)) return null;
  const out = {};
  for (const f of FIELDS) if (src[f] != null) out[f] = src[f];
  if (out.usage && out.raw == null) out.raw = totalTokens(out.usage);
  if (out.usage && out.cost == null) out.cost = Math.round(costUnits(out.usage) * 100) / 100;
  return out;
}
