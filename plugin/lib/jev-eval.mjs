import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { append } from './ledger.mjs';
import { cxHome } from './paths.mjs';
import { jevKey, loadCatalog } from './decide.mjs';
import { RULES, NO, YES } from './decide-rules.mjs';
import { DEFAULT_MODEL, httpTransport } from './backends/jev.mjs';

export const MAX_CALLS = 200;
const MID_TOP = 0.6;
const USD_PER_TOKEN = 0.042 / 1e6;

export function jsonl(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch { }
  }
  return out;
}

export function resolvedLabels(dir) {
  const m = new Map();
  for (const e of jsonl(join(dir, 'events.jsonl'))) if (e.type === 'decision.resolved') m.set(e.ref, e.label ?? null);
  for (const [ref, label] of m) if (label === null) m.delete(ref);
  return m;
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const QUESTION_OK = {
  noul: (q) => q.criteria === undefined || isObj(q.criteria),
  choice: (q) => isObj(q.criteria) && Object.keys(q.criteria).length > 0,
  score: (q) => Array.isArray(q.criteria) && q.criteria.length > 0,
};

export function loadVariant(file) {
  const body = readFileSync(file, 'utf8');
  let questions;
  try {
    questions = JSON.parse(body);
  } catch {
    throw new Error(`variant is not JSON: ${file}`);
  }
  const ok = Array.isArray(questions) && questions.length && questions.every((q) => q && typeof q.id === 'string' && typeof q.text === 'string' && QUESTION_OK[q.type]?.(q));
  if (!ok) {
    throw new Error(`variant must be a JSON array of questions { id, type, text, criteria } (choice: object, score: array, noul: optional object): ${file}`);
  }
  return { questions, hash: createHash('sha256').update(body).digest('hex').slice(0, 12) };
}

export function storedAnswers(r) {
  if (r.answers && (r.backend === 'jev' || (r.backend === 'inline' && (typeof r.jevSettled === 'boolean' || r.reason === 'unsettled')))) {
    return { answers: r.answers, jev: r.jev };
  }
  if (r.shadow?.answers && !r.shadow.error) return { answers: r.shadow.answers, jev: r.shadow.jev };
  return null;
}

const top = (probs) => Object.entries(probs ?? {}).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;

function tally(point, results, extra) {
  const cases = results.length;
  const settled = results.filter((x) => x.settled);
  const right = settled.filter((x) => x.label === x.truth).length;
  const confusion = {};
  for (const x of settled) if (x.label !== x.truth) confusion[`${x.truth}->${x.label}`] = (confusion[`${x.truth}->${x.label}`] ?? 0) + 1;
  const mid = {};
  for (const x of results) {
    for (const [id, a] of Object.entries(x.answers ?? {})) {
      let isMid;
      if (typeof a?.p === 'number') isMid = a.p > NO && a.p < YES;
      else if (a?.probs && typeof a.probs === 'object') isMid = Math.max(...Object.values(a.probs)) < MID_TOP;
      else continue;
      mid[id] ??= { n: 0, mid: 0 };
      mid[id].n++;
      if (isMid) mid[id].mid++;
    }
  }
  const round = (n) => Number(n.toFixed(3));
  const inTokens = results.reduce((s, x) => s + (x.inTok || 0), 0) + (extra.extraTokens ?? 0);
  const models = [...new Set(results.map((x) => x.model).filter(Boolean))].sort();
  return {
    point,
    mode: extra.mode,
    variant: extra.variant,
    model: models.length ? models.join(',') : null,
    cases,
    settled: settled.length,
    settle_rate: cases ? round(settled.length / cases) : null,
    accuracy: settled.length ? round(right / settled.length) : null,
    confusion,
    mid_band: Object.fromEntries(Object.entries(mid).map(([id, m]) => [id, round(m.mid / m.n)])),
    in_tokens: inTokens,
    usd: Number((inTokens * USD_PER_TOKEN).toFixed(6)),
    partial: extra.partial ?? false,
    ...(extra.mode === 'live' && { calls: extra.calls, errors: extra.errors }),
    ...(extra.shuffle && { shuffle: extra.shuffle, shuffle_errors: extra.shuffleErrors }),
  };
}

function offline(point, rule, dir, labels) {
  const results = [];
  for (const r of jsonl(join(dir, 'decisions.jsonl'))) {
    if (r.point !== point || !labels.has(r.id)) continue;
    const s = storedAnswers(r);
    if (!s) continue;
    const v = rule(s.answers);
    results.push({ truth: labels.get(r.id), label: v.label ?? null, settled: v.settled === true, answers: s.answers, inTok: Number(s.jev?.inTok) || 0, model: s.jev?.model });
  }
  return results;
}

export function offlineResults(point, workspace) {
  const spec = loadCatalog()[point];
  const rule = RULES[spec?.rule ?? point];
  if (!spec?.labels || !rule) throw new Error(`unknown decision point: ${point}`);
  const dir = join(workspace || cxHome(), 'ledger');
  const at = new Map();
  for (const e of jsonl(join(dir, 'events.jsonl'))) if (e.type === 'decision.resolved') at.set(e.ref, e.ts ?? null);
  const labels = resolvedLabels(dir);
  const out = [];
  for (const r of jsonl(join(dir, 'decisions.jsonl'))) {
    if (r.point !== point || !labels.has(r.id)) continue;
    const s = storedAnswers(r);
    if (!s) continue;
    const v = rule(s.answers);
    out.push({ truth: labels.get(r.id), label: v.label ?? null, settled: v.settled === true, at: at.get(r.id) ?? null });
  }
  return out;
}

export function caseRef(c, point, decisions) {
  if (c.point === point) return c.id;
  const head = decisions.find((r) => r.id === c.id);
  if (!head) return null;
  return decisions.find((r) => r.point === point && r.bundled && r.inputHash === head.inputHash && (r.ts ?? '') >= (head.ts ?? ''))?.id ?? null;
}

function caseQuestions(c, point) {
  const prefix = c.points ? `${point}.` : '';
  const out = [];
  for (const [id, q] of Object.entries(c.questions ?? {})) {
    if (!id.startsWith(prefix)) continue;
    out.push({ id: id.slice(prefix.length), type: q.type, text: q.instructions, ...(q.criteria && { criteria: q.criteria }) });
  }
  return out;
}

const reverseChoices = (questions) =>
  questions.map((q) => (q.type === 'choice' ? { ...q, criteria: Object.fromEntries(Object.entries(q.criteria).reverse()) } : q));

async function live(point, rule, dir, labels, { variant, shuffle, maxCalls, transport, env }) {
  const decisions = jsonl(join(dir, 'decisions.jsonl'));
  const cases = [];
  for (const c of [...jsonl(join(dir, 'jev-cases.1.jsonl')), ...jsonl(join(dir, 'jev-cases.jsonl'))]) {
    if (c.point !== point && !c.points?.includes(point)) continue;
    const ref = caseRef(c, point, decisions);
    if (ref && labels.has(ref)) cases.push({ c, truth: labels.get(ref) });
  }
  const results = [];
  let calls = 0, errors = 0, shuffleErrors = 0, extraTokens = 0, partial = false;
  const shuffled = shuffle ? { compared: 0, changed: 0 } : undefined;
  for (const { c, truth } of cases) {
    const questions = variant?.questions ?? caseQuestions(c, point);
    const reversed = shuffle && questions.some((q) => q.type === 'choice') ? reverseChoices(questions) : null;
    if (calls + (reversed ? 2 : 1) > maxCalls) {
      partial = true;
      break;
    }
    const callEnv = { ...env, CX_JEV_MODEL: env.CX_JEV_MODEL || c.model || DEFAULT_MODEL };
    const ask = (qs) => {
      calls++;
      return transport({ point, input: c.state, questions: qs }, { env: callEnv, retry: false });
    };
    let res;
    try {
      res = await ask(questions);
    } catch {
      errors++;
      continue;
    }
    const v = rule(res.answers);
    results.push({ truth, label: v.label ?? null, settled: v.settled === true, answers: res.answers, inTok: Number(res.jev?.inTok) || 0, model: callEnv.CX_JEV_MODEL });
    if (!reversed) continue;
    let alt;
    try {
      alt = await ask(reversed);
    } catch {
      shuffleErrors++;
      continue;
    }
    extraTokens += Number(alt.jev?.inTok) || 0;
    for (const q of questions.filter((x) => x.type === 'choice')) {
      shuffled.compared++;
      if (top(res.answers[q.id]?.probs) !== top(alt.answers?.[q.id]?.probs)) shuffled.changed++;
    }
  }
  return { results, calls, errors, shuffleErrors, extraTokens, partial, shuffle: shuffled };
}

export async function evalPoint({ point, workspace, offline: isOffline = false, variant, shuffle = false, maxCalls = MAX_CALLS, transport = httpTransport, env = process.env } = {}) {
  const spec = loadCatalog()[point];
  if (!spec?.labels) throw new Error(`unknown decision point: ${point}`);
  const rule = RULES[spec.rule ?? point];
  if (!rule) throw new Error(`no rule for decision point: ${point}`);
  const dir = join(workspace || cxHome(), 'ledger');
  if (!isOffline && transport === httpTransport && !jevKey(env)) throw new Error('JEV not configured');
  const labels = resolvedLabels(dir);
  const tag = variant?.hash ?? 'catalog';
  let out;
  if (isOffline) out = tally(point, offline(point, rule, dir, labels), { mode: 'offline', variant: tag });
  else {
    const r = await live(point, rule, dir, labels, { variant, shuffle, maxCalls, transport, env });
    out = tally(point, r.results, { mode: 'live', variant: tag, ...r });
  }
  append(join(dir, 'evals.jsonl'), {
    point,
    variant: out.variant,
    model: out.model,
    mode: out.mode,
    cases: out.cases,
    settle_rate: out.settle_rate,
    accuracy: out.accuracy,
    in_tokens: out.in_tokens,
    usd: out.usd,
    ...(out.partial && { partial: true }),
  });
  return out;
}
