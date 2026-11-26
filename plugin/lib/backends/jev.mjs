import { existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { append } from '../ledger.mjs';
import { cxHome } from '../paths.mjs';
import { asText } from './inline.mjs';

const keyOf = (env) => env.TYPESAFE_API_KEY || env.JEV_TYPESAFE_AI || '';
const DEFAULT_URL = 'https://api.typesafe.ai';
export const DEFAULT_MODEL = 'jev-1.14.0';

export function buildRequest({ input, questions }, env = {}) {
  const qs = {};
  for (const q of questions) {
    qs[q.id] = { type: q.type, instructions: q.text, ...(q.criteria && { criteria: q.criteria }) };
  }
  const state = typeof input === 'string' ? { message: input } : input;
  return { model: env.CX_JEV_MODEL || DEFAULT_MODEL, state, questions: qs };
}

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const malformed = (what) => new Error(`JEV malformed response: ${what}`);

export function mapAnswers(body, questions) {
  const out = {};
  for (const q of questions) {
    const a = body?.answers?.[q.id];
    if (a?.type !== q.type) throw malformed(`no ${q.type} answer for ${q.id}`);
    if (q.type === 'noul') {
      if (!isNum(a.noul)) throw malformed(`${q.id}.noul`);
      out[q.id] = { p: a.noul };
    } else if (q.type === 'choice') {
      const probs = {};
      for (const o of Object.keys(q.criteria)) {
        if (!isNum(a.probabilities?.[o])) throw malformed(`${q.id}.probabilities.${o}`);
        probs[o] = a.probabilities[o];
      }
      out[q.id] = { probs };
    } else {
      const probs = q.criteria.map((_, i) => a.probabilities?.[String(i)]);
      if (!probs.every(isNum)) throw malformed(`${q.id}.probabilities`);
      out[q.id] = { probs };
    }
  }
  return out;
}

const excerpt = (text, key) => text.split(key).join('***').replace(/\s+/g, ' ').slice(0, 200);

const RETRY_DEFAULT_MS = 500;
const P50_MS = 400;

const NO_DEADLINE_MAX_WAIT_MS = 2000;

function retryWaitMs(value) {
  const s = (value ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s) * 1000;
  if (!s || s.startsWith('-')) return RETRY_DEFAULT_MS;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : RETRY_DEFAULT_MS;
}

const abortableWait = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export async function httpTransport(payload, { signal, env = {}, deadline, retry = true } = {}) {
  const key = keyOf(env);
  if (!key) throw new Error('JEV not configured');
  const url = `${(env.CX_JEV_URL || DEFAULT_URL).replace(/\/+$/, '')}/v1/systemone`;
  const send = () =>
    fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(buildRequest(payload, env)),
      signal,
    });
  let res = await send();
  if (retry && (res.status === 429 || res.status === 529)) {
    const wait = retryWaitMs(res.headers.get('retry-after'));
    if (deadline === undefined ? wait <= NO_DEADLINE_MAX_WAIT_MS : wait + P50_MS < deadline - Date.now()) {
      await res.text().catch(() => {});
      await abortableWait(wait, signal);
      res = await send();
    }
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`JEV HTTP ${res.status}: ${excerpt(text, key)}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw malformed(excerpt(text, key));
  }
  return { answers: mapAnswers(body, payload.questions), jev: { model: body.model, inTok: body.usage?.input_tokens } };
}

export function readSensitive(workspace) {
  if (!workspace) return [];
  try {
    return JSON.parse(readFileSync(join(workspace, 'sensitive.json'), 'utf8'));
  } catch {
    return [];
  }
}

function withTimeout(promise, ms, ac) {
  let timer;
  const expire = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Error(`JEV timeout after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, expire]).finally(() => clearTimeout(timer));
}

export async function ask({
  point,
  input,
  spec,
  env = {},
  workspace,
  timeoutMs = 2000,
  transport = httpTransport,
  loadScrub = () => import('../scrub.mjs'),
}) {
  const { scrub, scrubContext, restore, residualRisk } = await loadScrub();
  const sensitive = readSensitive(workspace);
  const ctx = scrubContext?.();
  const strict = env.CX_EGRESS === 'strict';
  let risky = false;
  const merged = { vault: new Map(), counts: {} };
  const one = (str) => {
    const r = scrub(str, { sensitive, ctx });
    if (!ctx) {
      if (r.vault instanceof Map) for (const [k, v] of r.vault) merged.vault.set(k, v);
      else merged.vault = r.vault;
      for (const [k, n] of Object.entries(r.counts ?? {})) merged.counts[k] = (merged.counts[k] ?? 0) + n;
    }
    if (strict && residualRisk(r.text).length) risky = true;
    return r.text;
  };
  const path = new WeakSet();
  const walk = (v) => {
    if (typeof v === 'string') return one(v);
    if (!v || typeof v !== 'object') return v;
    if (path.has(v)) throw new TypeError('JEV input has a circular reference');
    path.add(v);
    let out;
    if (Array.isArray(v)) out = v.map(walk);
    else {
      const seen = new Set();
      const entries = [];
      for (const [k, x] of Object.entries(v)) {
        const base = one(k);
        let key = base;
        for (let i = 2; seen.has(key); i++) key = `${base}_${i}`;
        seen.add(key);
        entries.push([key, walk(x)]);
      }
      out = Object.fromEntries(entries);
    }
    path.delete(v);
    return out;
  };
  const sent = input && typeof input === 'object' ? walk(input) : one(asText(input));
  const s = ctx ? { vault: ctx.vault, counts: ctx.counts } : merged;
  if (risky) {
    throw Object.assign(new Error('residual risk after scrub'), { code: 'EGRESS_BLOCKED', scrub: s.counts });
  }
  const ac = new AbortController();
  const request = buildRequest({ input: sent, questions: spec.questions }, env);
  let res;
  try {
    res = await withTimeout(
      transport({ point, input: sent, questions: spec.questions }, { signal: ac.signal, env, deadline: Date.now() + timeoutMs }),
      timeoutMs,
      ac,
    );
  } catch (e) {
    try {
      if (e && typeof e === 'object') e.sent = request;
    } catch { }
    throw e;
  }
  const wrapped = res && typeof res === 'object' && res.answers && typeof res.answers === 'object';
  const raw = wrapped ? res.answers : res;
  const answers = JSON.parse(JSON.stringify(raw), (_, v) => (typeof v === 'string' ? restore(v, s.vault) : v));
  return { answers, scrub: s.counts, sent: request, ...(wrapped && res.jev && { jev: res.jev }) };
}

const CASES_MAX = 20 * 1024 * 1024;

export function logCase(workspace, { id, point, sent, points, error },{ maxBytes = CASES_MAX } = {}) {
  if (!sent) return;
  try {
    const dir = join(workspace || cxHome(), 'ledger');
    const file = join(dir, 'jev-cases.jsonl');
    if (existsSync(file) && statSync(file).size >= maxBytes) renameSync(file, join(dir, 'jev-cases.1.jsonl'));
    append(file, { id, point, ...sent, ...(points && { points }), ...(error && { error }) });
  } catch { }
}
