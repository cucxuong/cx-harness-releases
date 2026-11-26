import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { append } from './ledger.mjs';
import { loadCatalog } from './decide.mjs';
import { caseRef, jsonl, resolvedLabels, storedAnswers } from './jev-eval.mjs';
import { claudeArgs, parseUsage, runClaude } from './backends/llm.mjs';

export const LABEL_POINTS = ['intake.level'];
export const SAMPLE = 200;
export const BATCH = 20;
export const CALL_TIMEOUT_MS = 180000;
export const BUDGET_MS = 12 * 60000;
export const MESSAGE_CHARS = 2000;
export const WIP_CHARS = 500;
export const MODEL = 'sonnet';
export const BY = `llm:${MODEL}`;

const text = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export function sampleCases(point, dir) {
  const decisions = jsonl(join(dir, 'decisions.jsonl'));
  const labelled = resolvedLabels(dir);
  const rows = new Map();
  for (const c of [...jsonl(join(dir, 'jev-cases.1.jsonl')), ...jsonl(join(dir, 'jev-cases.jsonl'))]) {
    if (c.point !== point && !c.points?.includes(point)) continue;
    const ref = caseRef(c, point, decisions);
    if (ref) rows.set(ref, c);
  }
  return decisions
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.point === point && r.id && !labelled.has(r.id) && storedAnswers(r))
    .sort((a, b) => (b.r.ts ?? '').localeCompare(a.r.ts ?? '') || b.i - a.i)
    .slice(0, SAMPLE)
    .map(({ r }) => {
      const state = rows.get(r.id)?.state;
      return state ? { ref: r.id, message: text(state.message).slice(0, MESSAGE_CHARS), wip: text(state.work_in_progress).slice(0, WIP_CHARS) } : { ref: r.id };
    });
}

export function buildLabelPrompt(point, labels, cases) {
  const lines = [
    `You label past user messages to a coding assistant for the decision point ${point}.`,
    'For each case, choose the one label that fits the message best, given the work in progress at that time.',
    'Labels:',
    ...Object.entries(labels).map(([label, desc]) => `- ${label}: ${desc}`),
    '',
    'Cases:',
  ];
  cases.forEach((c, i) => lines.push(`Case ${i + 1}:`, `message: ${JSON.stringify(c.message)}`, `work in progress: ${JSON.stringify(c.wip)}`, ''));
  lines.push('Reply with only one JSON object that maps each case number to one label, for example {"1": "L0"}.');
  return lines.join('\n');
}

export function parseBatch(stdout, n) {
  let outer;
  try {
    outer = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!outer || outer.is_error) return null;
  const body = String(outer.result ?? '');
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  let obj;
  try {
    obj = JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const k of Object.keys(obj)) {
    const i = Number(k);
    if (!Number.isInteger(i) || String(i) !== k || i < 1 || i > n) return null;
  }
  return obj;
}

const tokensOf = (stdout) => Object.values(parseUsage(stdout) ?? {}).reduce((s, v) => s + v, 0);

export async function labelDecisions(workspace, { runner = runClaude, now = Date.now, run = randomBytes(4).toString('hex'), points = LABEL_POINTS } = {}) {
  const dir = join(workspace, 'ledger');
  const events = join(dir, 'events.jsonl');
  const began = now();
  const out = { run, sample: 0, labelled: 0, skipped: 0, failed: 0, calls: 0, tokens: 0 };
  const catalog = loadCatalog();
  for (const point of points) {
    const labels = catalog[point]?.labels;
    if (!labels) throw new Error(`unknown decision point: ${point}`);
    const sample = sampleCases(point, dir);
    out.sample += sample.length;
    const cases = sample.filter((c) => c.message !== undefined);
    out.skipped += sample.length - cases.length;
    for (let at = 0; at < cases.length; at += BATCH) {
      if (now() - began >= BUDGET_MS) {
        out.skipped += cases.length - at;
        break;
      }
      const batch = cases.slice(at, at + BATCH);
      out.calls++;
      let stdout;
      try {
        stdout = await runner(claudeArgs(MODEL), buildLabelPrompt(point, labels, batch), { timeoutMs: CALL_TIMEOUT_MS });
      } catch {
        out.failed += batch.length;
        continue;
      }
      out.tokens += tokensOf(stdout);
      const reply = parseBatch(stdout, batch.length);
      if (!reply) {
        out.failed += batch.length;
        continue;
      }
      batch.forEach((c, i) => {
        const label = reply[String(i + 1)];
        if (typeof label !== 'string' || !Object.hasOwn(labels, label)) {
          out.skipped++;
          return;
        }
        append(events, { type: 'decision.resolved', ref: c.ref, label, by: BY, run });
        out.labelled++;
      });
    }
  }
  return out;
}

export function unlabelRun(workspace, run) {
  const file = join(workspace, 'ledger', 'events.jsonl');
  const latest = new Map();
  for (const e of jsonl(file)) if (e.type === 'decision.resolved') latest.set(e.ref, e);
  let n = 0;
  for (const [ref, e] of latest) {
    if (e.run !== run || e.label == null) continue;
    append(file, { type: 'decision.resolved', ref, label: null, by: BY, run });
    n++;
  }
  return n;
}
