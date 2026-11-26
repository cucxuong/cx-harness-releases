import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { isTopicDir, readTicket, topicFm, topicsRoot } from '../topic.mjs';
import { normPath } from '../paths.mjs';
import { projectPath, resolveProject, topicFolders } from '../project.mjs';
import { fromTranscript } from '../usage.mjs';
import { configDirsFor, mapTicketAgents, roleClass, ticketUsage } from '../ticketAgents.mjs';

export const TIERS = JSON.parse(readFileSync(new URL('../../catalog/tiers.json', import.meta.url), 'utf8'));
export const TIER_ORDER = Object.keys(TIERS).filter((n) => n !== 'fable');

export const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
export function fail(msg) {
  process.stderr.write(`cx-exec: ${msg}\n`);
  process.exit(1);
}
export const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
export const clip = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '~' : s);

export function specDir(arg, flags) {
  if (!arg) fail('missing <spec-dir>');
  if (isTopicDir(arg)) return resolve(arg);
  let ws = null;
  if (flags.project) ws = projectPath(flags.project);
  else ws = resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path;
  const dir = ws && join(topicsRoot(normPath(ws)), arg);
  if (!dir || !isTopicDir(dir)) fail(`spec not found: ${arg}`);
  return dir;
}

export function ticketOrFail(dir, id) {
  return readTicket(dir, id) ?? fail(`task ${id} not found in ${basename(dir)}`);
}

export function expectedFiles(body) {
  const m = /^\s*-\s*files:\s*(.+)$/im.exec(body);
  if (!m) return [];
  const ticks = [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
  return ticks.length ? ticks : m[1].split(/[,\s]+/).filter((s) => s && !/^\(new\)$/i.test(s));
}

export function latestStartKind(dir, id) {
  let kind = null;
  for (const e of jsonl(join(dir, 'ledger.jsonl'))) if (e.type === 'task.start' && e.task === id) kind = e.kind ?? null;
  return kind;
}

export function workerHold(dir, id) {
  let start = -1;
  let act = null;
  let actAt = -1;
  let cleaned = -1;
  jsonl(join(dir, 'ledger.jsonl')).forEach((e, i) => {
    if (e?.task !== id) return;
    if (e.type === 'task.start') start = i;
    else if (e.type === 'worker.stop' || e.type === 'worker.restart') { act = e.type; actAt = i; }
    else if (e.type === 'task.stopped.cleaned') cleaned = i;
  });
  if (!act || actAt < start) return null;
  return { text: `the person ${act === 'worker.stop' ? 'stopped' : 'restarted'} the worker of ${id} in the app`, cleaned: cleaned > actAt };
}

export const jsonl = (f) => read(f).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

export function readUsage(path) {
  try { return fromTranscript(path); } catch (e) { fail(`bad --transcript: ${e.message}`); }
}

function attemptOf(dir, id) {
  let n = 0;
  for (const e of jsonl(join(dir, 'ledger.jsonl'))) if (e.type === 'task.start' && e.task === id && e.role !== 'tester') n++;
  return n ? { attempt: n } : {};
}
export function agentUsage(dir, id) {
  const attempt = attemptOf(dir, id);
  if (latestStartKind(dir, id) !== 'agent') return attempt;
  try {
    const map = mapTicketAgents(dir, { configDirs: configDirsFor(dir) });
    const mine = map.agents.filter((a) => a.ticket === id);
    return {
      ...attempt, ...(ticketUsage(map, id) ?? {}),
      ...(mine.length && { rounds: mine.filter((a) => roleClass(a.role) === 'workers').length, reviews: mine.filter((a) => roleClass(a.role) === 'reviewers').length }),
    };
  } catch {
    return attempt;
  }
}

export function gitIn(cwd, args, opts = {}) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...opts });
}

export function codeDir(dir, flags) {
  const fm = topicFm(dir);
  const first = topicFolders(dirname(dirname(dir)), fm.folders).paths[0];
  const found = [fm.worktree, flags.repo, first].find((p) => p && existsSync(p));
  return found ? normPath(found) : null;
}

export function workDir(dir, flags) {
  const fm = topicFm(dir);
  const first = topicFolders(dirname(dirname(dir)), fm.folders).paths[0];
  for (const p of [fm.worktree, flags.repo, first]) if (p && existsSync(p)) return normPath(p);
  return process.cwd();
}
