import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { append } from './ledger.mjs';
import { loadEnv } from './env.mjs';
import { cxHome } from './paths.mjs';
import { resolveProject } from './project.mjs';
import { RULES } from './decide-rules.mjs';
import * as inline from './backends/inline.mjs';
import * as llm from './backends/llm.mjs';
import * as jev from './backends/jev.mjs';

const CATALOG = new URL('../catalog/decide-points.json', import.meta.url);
const DEFAULT_BACKENDS = { jev: jev.ask, llm: llm.ask, inline: inline.ask };

export function loadCatalog() {
  return JSON.parse(readFileSync(CATALOG, 'utf8'));
}

export const jevKey = (env) => env.TYPESAFE_API_KEY || env.JEV_TYPESAFE_AI || '';

const MODEL_RE = /^[a-z][a-z0-9.-]*$/;
export function pointModels(spec) {
  const list = Array.isArray(spec.models) ? spec.models.filter((m) => typeof m === 'string' && MODEL_RE.test(m)) : [];
  return list.length ? list : ['haiku'];
}

export function backendChain(spec, env, inSession, mode = 'on') {
  const chain = [];
  if (spec.questions?.length && mode !== 'shadow') {
    if (mode === 'on' && env.CX_JEV === 'on' && jevKey(env)) chain.push('jev');
    if (!inSession) for (const m of pointModels(spec)) chain.push(`llm:${m}`);
  }
  chain.push('inline');
  return chain;
}

function addUsage(a, b) {
  if (!b) return a;
  const out = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b)) if (typeof v === 'number') out[k] = (out[k] ?? 0) + v;
  return out;
}

const MODES = ['off', 'shadow', 'on'];
export function pointMode(point, spec, env) {
  const v = String(env[`CX_JEV_MODE_${point.toUpperCase().replaceAll('.', '_')}`] ?? '').toLowerCase();
  if (MODES.includes(v)) return v;
  return MODES.includes(spec.mode) ? spec.mode : 'shadow';
}

async function shadowCall({ point, input, spec, env, workspace, rule, backends }) {
  if (!spec.questions?.length || env.CX_JEV !== 'on' || !jevKey(env)) return undefined;
  const t0 = Date.now();
  let sent;
  try {
    const res = await backends.jev({ point, input, spec, env, workspace, timeoutMs: spec.timeoutMs });
    sent = res.sent;
    if (res.pending) throw new Error('jev returned no answers');
    checkAnswers(spec, res.answers);
    return { label: rule(res.answers).label ?? null, answers: res.answers, ms: Date.now() - t0, ...(res.jev && { jev: res.jev }), sent };
  } catch (e) {
    return { error: e.message, ms: Date.now() - t0, sent: sent ?? e.sent };
  }
}

const isP = (x) => typeof x === 'number' && x >= 0 && x <= 1;
const SHAPE_OK = {
  noul: (a) => isP(a?.p),
  choice: (a, q) => Object.keys(q.criteria).every((o) => isP(a?.probs?.[o])),
  score: (a, q) => Array.isArray(a?.probs) && a.probs.length === q.criteria.length && a.probs.every(isP),
};

export function checkAnswers(spec, answers) {
  for (const q of spec.questions) {
    if (!SHAPE_OK[q.type](answers?.[q.id], q)) throw new Error(`bad answer for ${q.id}`);
  }
}

function ledgerFile(workspace) {
  return join(workspace || cxHome(), 'ledger', 'decisions.jsonl');
}

export function resolve(ref, label, workspace) {
  return append(join(workspace || cxHome(), 'ledger', 'events.jsonl'), { type: 'decision.resolved', ref, label });
}

const hash = (input) =>
  createHash('sha256')
    .update(typeof input === 'string' ? input : JSON.stringify(input))
    .digest('hex');

async function runChain({ point, input, spec, env, workspace, chain, backends, rule }) {
  const out = { escalated: false };
  if (chain.includes('jev')) out.jevSettled = null;
  const warnings = [];
  let hint;
  for (const [i, step] of chain.entries()) {
    const [name, model] = step.split(':');
    out.backend = name;
    out.escalated = i > 0;
    if (model) out.model = model;
    const call = model ? { model } : null;
    if (call) (out.llmCalls ??= []).push(call);
    try {
      const res = await backends[name]({ point, input, spec, env, workspace, hint, timeoutMs: spec.timeoutMs, llmTimeoutMs: spec.llmTimeoutMs, ...(model && { model }) });
      if (res.scrub) out.scrub = res.scrub;
      if (res.usage) {
        out.usage = addUsage(out.usage, res.usage);
        if (call) call.usage = res.usage;
      }
      if (res.jev) out.jev = res.jev;
      if (res.sent) out.sent = res.sent;
      if (res.pending) return { ...out, label: null, settled: false, pending: true, prompt: res.prompt, warnings };
      checkAnswers(spec, res.answers);
      const verdict = rule(res.answers);
      out.answers = res.answers;
      if (name === 'jev') out.jevSettled = verdict.settled === true;
      if (verdict.settled) return { ...out, ...verdict, warnings };
      hint = { backend: step, answers: res.answers };
      out.reason = 'unsettled';
    } catch (e) {
      if (e.code === 'EGRESS_BLOCKED') out.reason = 'egress-blocked';
      else {
        warnings.push(`${step}: ${e.message}`);
        if (call) call.error = String(e.message).slice(0, 200);
        if (name === 'jev' && (e.sent || out.sent)) {
          out.sent = e.sent ?? out.sent;
          out.sentError = e.message;
        }
      }
    }
  }
  throw new Error('decide: backend chain ended without inline');
}

export async function decide({ point, input, env, backends, inSession = true, workspace, cwd, sessionId, bundle } = {}) {
  const spec = { timeoutMs: 2000, ...loadCatalog()[point] };
  if (!spec.labels) throw new Error(`unknown decision point: ${point}`);
  const rule = RULES[spec.rule ?? point];
  if (!rule) throw new Error(`no rule for decision point: ${point}`);
  const ws = workspace ?? resolveProject({ cwd, sessionId })?.path;
  const vars = env ?? loadEnv({ cwd, sessionId, workspace: ws }).values;
  const mode = pointMode(point, spec, vars);
  const chain = backendChain(spec, vars, inSession, mode);
  const all = { ...DEFAULT_BACKENDS, ...backends };

  const started = Date.now();
  const shadowing = mode === 'shadow' ? shadowCall({ point, input, spec, env: vars, workspace: ws, rule, backends: all }) : undefined;
  const r = await runChain({ point, input, spec, env: vars, workspace: ws, chain, rule, backends: all });
  const elapsed = Date.now() - started;
  const latencyMs = bundle ? bundle.sharedMs() + Math.max(0, elapsed - (chain.includes('jev') ? bundle.waited[point] ?? 0 : 0)) : elapsed;
  const { sent: shadowSent, ...shadow } = (await shadowing) ?? {};
  const hasShadow = Object.keys(shadow).length > 0;
  const { warnings, prompt, scrub, sent, sentError, ...result } = r;
  if (warnings.length) result.warning = warnings.join('; ');
  const rec = append(ledgerFile(ws), {
    point,
    ...result,
    ...(scrub && { scrub }),
    mode,
    ...(hasShadow && { shadow }),
    latencyMs,
    ...(bundle && { bundled: true }),
    inputHash: hash(input),
  });
  if (!bundle) jev.logCase(ws, { id: rec.id, point, sent: sent ?? shadowSent, error: sent ? sentError : shadow.error });
  return { id: rec.id, ...result, mode, ...(hasShadow && { shadow }), ...(prompt && { prompt }) };
}

export async function decideMany({ points: requested, input, env, backends, inSession = true, workspace, cwd, sessionId } = {}) {
  const points = [...new Set(requested)];
  const ws = workspace ?? resolveProject({ cwd, sessionId })?.path;
  const vars = env ?? loadEnv({ cwd, sessionId, workspace: ws }).values;
  const all = { ...DEFAULT_BACKENDS, ...backends };
  const catalog = loadCatalog();
  const questions = [];
  const joined = [];
  let timeoutMs = Infinity;
  for (const point of points) {
    const spec = catalog[point];
    if (!spec?.labels) throw new Error(`unknown decision point: ${point}`);
    if (!RULES[spec.rule ?? point]) throw new Error(`no rule for decision point: ${point}`);
    if (!spec.questions?.length || pointMode(point, spec, vars) === 'off') continue;
    if (vars.CX_JEV !== 'on' || !jevKey(vars)) continue;
    joined.push(point);
    for (const q of spec.questions) questions.push({ ...q, id: `${point}.${q.id}` });
    timeoutMs = Math.min(timeoutMs, spec.timeoutMs ?? 2000);
  }
  let sharedMs = 0;
  const bundle = { waited: {}, sharedMs: () => sharedMs, points: joined };
  let shared;
  if (questions.length) {
    const t0 = Date.now();
    shared = Promise.resolve(all.jev({ point: points.join('+'), input, spec: { questions }, env: vars, workspace: ws, timeoutMs }))
      .then(
        (r) => ((bundle.sent = r?.sent), r),
        (e) => {
          bundle.sent = e?.sent;
          bundle.error = e?.message;
          throw e;
        },
      )
      .finally(() => (sharedMs = Date.now() - t0));
    shared.catch(() => {});
  }
  let tokensTaken = false;
  const split = async ({ point }) => {
    const w0 = Date.now();
    let res;
    try {
      res = await shared;
    } finally {
      bundle.waited[point] = Date.now() - w0;
    }
    const prefix = `${point}.`;
    const answers = {};
    for (const [id, a] of Object.entries(res.answers ?? {})) if (id.startsWith(prefix)) answers[id.slice(prefix.length)] = a;
    const { jev: meta, sent: _sent, ...rest } = res;
    const own = meta && !tokensTaken ? { jev: meta } : {};
    if (meta) tokensTaken = true;
    return { ...rest, ...own, answers };
  };
  const out = {};
  for (const point of points) {
    out[point] = await decide({
      point, input, env: vars, workspace: ws, inSession,
      backends: { ...backends, ...(shared && { jev: split }) },
      ...(shared && { bundle }),
    });
  }
  if (bundle.sent && joined.length) jev.logCase(ws, { id: out[joined[0]].id, point: joined[0], sent: bundle.sent, points: joined, error: bundle.error });
  return out;
}
