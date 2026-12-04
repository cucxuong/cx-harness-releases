import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../lib/decide.mjs';
import { loadEnv } from '../lib/env.mjs';
import { MAX_CALLS, evalPoint, loadVariant } from '../lib/jev-eval.mjs';
import { reviewDecisions, reviewNote } from '../lib/decisionReview.mjs';
import { labelDecisions, unlabelRun } from '../lib/decisionLabel.mjs';
import { append } from '../lib/ledger.mjs';
import { reviewTriageNext } from '../lib/next.mjs';
import { resolveRepo } from '../lib/launch.mjs';
import { resolveProject } from '../lib/project.mjs';
import { isTopicDir, readTicket } from '../lib/topic.mjs';

const USAGE = 'cx-decide <point> --input <json|@file> [--spec <dir> --task <id>] (spec.work: --spec <dir> alone; '
  + 'review.triage: --spec <dir> --task <id> --range <a>..<b> [--repo <path>] instead of --input)';
const TOPIC_POINTS = new Set(['spec.work']);

class CliError extends Error {
  constructor(exit, message) {
    super(message);
    this.exit = exit;
  }
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (i + 1 < argv.length) flags[k] = argv[++i];
    else throw new CliError(2, `--${k} needs a value`);
  }
  return { pos, flags };
}

export function readInput(raw) {
  let text = raw;
  if (raw.startsWith('@')) {
    try {
      text = readFileSync(raw.slice(1), 'utf8');
    } catch (e) {
      throw new CliError(2, `--input file unreadable: ${raw.slice(1)} (${e.code ?? e.message})`);
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(2, `--input is not JSON: ${raw.startsWith('@') ? raw.slice(1) : 'inline value'}`);
  }
}

const EVAL_USAGE = 'cx-decide eval <point> [--variant <file>] [--shuffle] [--max-calls N] [--offline] [--project <path>]';
const EVAL_BOOLS = new Set(['shuffle', 'offline']);

const REVIEW_USAGE = 'usage: cx-decide review [--project <path>] [--since <iso>] [--dry] [--no-label] | review --unlabel <run> [--project <path>]';
export async function reviewMain(argv, { runner, now, write = (s) => process.stdout.write(s) } = {}) {
  const dry = argv.includes('--dry');
  const noLabel = argv.includes('--no-label');
  const { pos, flags } = parseArgs(argv.filter((a) => a !== '--dry' && a !== '--no-label'));
  if (pos.length) throw new CliError(2, REVIEW_USAGE);
  const workspace = flags.project ?? resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path;
  if (!workspace) throw new CliError(2, 'review: no project here (--project <path>)');
  if (flags.unlabel !== undefined) {
    const n = unlabelRun(workspace, flags.unlabel);
    write(JSON.stringify({ run: flags.unlabel, unlabelled: n, note: `unlabelled ${n} decision${n === 1 ? '' : 's'} of run ${flags.unlabel}` }) + '\n');
    return;
  }
  const l = dry || noLabel ? null : await labelDecisions(workspace, { ...(runner && { runner }), ...(now && { now }) });
  const r = reviewDecisions(workspace, { since: flags.since ?? null, dry });
  if (!l) {
    write(JSON.stringify({ ...r, note: reviewNote(r) }) + '\n');
    return;
  }
  const labelling = { labelled: l.labelled, skipped: l.skipped, failed: l.failed, tokens: l.tokens };
  const head = `labelling run ${l.run}: ${l.labelled} labelled, ${l.skipped} skipped, ${l.failed} failed, ${l.tokens} tokens`;
  write(JSON.stringify({ ...r, run: l.run, labelling, note: `${head}; ${reviewNote(r)}` }) + '\n');
}

async function evalMain(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (EVAL_BOOLS.has(k)) flags[k] = true;
    else if (['variant', 'max-calls', 'project'].includes(k) && i + 1 < argv.length) flags[k] = argv[++i];
    else throw new CliError(2, `usage: ${EVAL_USAGE}`);
  }
  if (pos.length !== 1) throw new CliError(2, `usage: ${EVAL_USAGE}`);
  if (flags.offline && (flags.variant !== undefined || flags.shuffle)) throw new CliError(2, '--offline re-scores stored answers; --variant and --shuffle need a live replay');
  const maxCalls = flags['max-calls'] === undefined ? MAX_CALLS : Number(flags['max-calls']);
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new CliError(2, '--max-calls must be a positive integer');
  let variant;
  if (flags.variant !== undefined) {
    try {
      variant = loadVariant(flags.variant);
    } catch (e) {
      throw new CliError(2, e.code ? `--variant file unreadable: ${flags.variant} (${e.code})` : e.message);
    }
  }
  const workspace = flags.project ?? resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path;
  const env = loadEnv({ cwd: process.cwd(), workspace }).values;
  const report = await evalPoint({ point: pos[0], workspace, offline: !!flags.offline, variant, shuffle: !!flags.shuffle, maxCalls, env });
  process.stdout.write(JSON.stringify(report) + '\n');
}

export function withPlanBlock(input, spec, task) {
  if (!spec || !task || !input || typeof input !== 'object' || Array.isArray(input) || input.plan_block) return input;
  let block = '';
  try { block = readTicket(spec, task)?.plan ?? ''; } catch { return input; }
  return block ? { ...input, plan_block: block.slice(0, 4000) } : input;
}

export function buildTriageInput({ spec, task, range, repo }) {
  if (!spec || !task) throw new CliError(2, '--range needs --spec and --task');
  if (!isTopicDir(spec)) throw new CliError(2, `--spec is not a topic folder: ${spec}`);
  const ticket = readTicket(spec, task);
  if (!ticket) throw new CliError(2, `ticket not found: ${task} in ${spec}`);
  let dir = repo;
  if (dir === undefined) {
    try { dir = resolveRepo(spec).repo; } catch (e) { throw new CliError(2, `repo not found: ${e.message} (--repo <path>)`); }
  }
  if (!existsSync(dir)) throw new CliError(2, `repo not found: ${dir}`);
  let out;
  try {
    out = execFileSync('git', ['-C', dir, 'diff', '--name-only', range], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw new CliError(2, `range unreadable: ${range} in ${dir} (${String(e.stderr || e.message).trim().split('\n')[0]})`);
  }
  return {
    task: ticket.title,
    files: out.split(/\r?\n/).filter(Boolean),
    range,
    requirements: ticket.requirements.map((r) => r.text).join('\n'),
  };
}

async function main(argv) {
  if (argv[0] === 'eval') return evalMain(argv.slice(1));
  if (argv[0] === 'review') return reviewMain(argv.slice(1));
  const { pos, flags } = parseArgs(argv);
  const triageRange = pos[0] === 'review.triage' && flags.input === undefined && flags.range !== undefined;
  if (pos.length !== 1 || (flags.input === undefined && !triageRange)) throw new CliError(2, `usage: ${USAGE}`);
  const link = flags.spec !== undefined || flags.task !== undefined;
  const topicLevel = TOPIC_POINTS.has(pos[0]);
  if (link && topicLevel && flags.task !== undefined) throw new CliError(2, `${pos[0]} is decided for a topic: --spec <dir> without --task`);
  if (link && !topicLevel && (flags.spec === undefined || flags.task === undefined)) throw new CliError(2, '--spec and --task go together');
  if (link && !isTopicDir(flags.spec)) throw new CliError(2, `--spec is not a topic folder: ${flags.spec}`);
  const input = withPlanBlock(triageRange ? buildTriageInput({ spec: flags.spec, task: flags.task, range: flags.range, repo: flags.repo }) : readInput(flags.input), flags.spec, flags.task);
  const workspace = link ? resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path : undefined;
  const result = await decide({ point: pos[0], input, ...(workspace && { workspace }) });
  if (link && result.id) {
    if (topicLevel) append(join(flags.spec, 'ledger.jsonl'), { type: `${pos[0]}.decided`, point: pos[0], ref: result.id, workspace: workspace ?? null });
    else append(join(flags.spec, 'ledger.jsonl'), { type: 'decision.task', task: flags.task, point: pos[0], ref: result.id, workspace: workspace ?? null });
  }
  if (pos[0] === 'review.triage') result.next = reviewTriageNext(result.mode);
  process.stdout.write(JSON.stringify(result) + '\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    const exit = e instanceof CliError ? e.exit : 1;
    process.stderr.write(`cx-decide: ${e.message}\n`);
    process.exitCode = exit;
  });
}
