import { readFileSync } from 'node:fs';

export const FACTORS = { cache_read: 0.1, write_5m: 1.25, write_1h: 2, output: 5 };

export const emptyUsage = () => ({ input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function messages(path) {
  const byId = new Map();
  let anon = 0;
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    const u = e?.message?.usage;
    if (e?.type !== 'assistant' || !u) continue;
    const cc = u.cache_creation;
    const w5 = cc ? num(cc.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens);
    const w1 = cc ? num(cc.ephemeral_1h_input_tokens) : 0;
    byId.set(e.message.id ?? `anon-${anon++}`, {
      input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens),
      cache_write_5m: w5, cache_write_1h: w1,
    });
  }
  return byId;
}

function sumOf(list) {
  const t = emptyUsage();
  for (const m of list) for (const k of Object.keys(t)) t[k] += m[k];
  return t;
}

export function fromTranscript(path) {
  const byId = messages(path);
  if (!byId.size) throw new Error(`no assistant usage in transcript: ${path}`);
  return sumOf(byId.values());
}

const contextOf = (m) => m.input + m.cache_read + m.cache_write_5m + m.cache_write_1h;

export function transcriptStats(path) {
  let byId;
  try { byId = messages(path); } catch { return null; }
  if (!byId.size) return null;
  const list = [...byId.values()];
  return { usage: sumOf(list), calls: list.length, peak_context: Math.max(...list.map(contextOf)) };
}

export function sumStats(list) {
  if (!list.length) return null;
  return { usage: sumOf(list.map((s) => s.usage)), calls: list.reduce((n, s) => n + s.calls, 0), peak_context: Math.max(...list.map((s) => s.peak_context)) };
}

export const totalTokens = (u) => u.input + u.output + u.cache_read + u.cache_write_5m + u.cache_write_1h;

export function costUnits(u) {
  return u.input + FACTORS.write_5m * u.cache_write_5m + FACTORS.write_1h * u.cache_write_1h
    + FACTORS.cache_read * u.cache_read + FACTORS.output * u.output;
}
