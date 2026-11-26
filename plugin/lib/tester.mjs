import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readTickets, topicFm } from './topic.mjs';

const TESTER = JSON.parse(readFileSync(new URL('../catalog/tester.json', import.meta.url), 'utf8'));
export const TESTER_EVENTS = ['tester.tests', 'tester.amend', 'tester.dispute'];
const LOAD_RE = /Cannot find module|ERR_MODULE_NOT_FOUND|does not provide an export|Failed to resolve import|Failed to load|is not a function|is not defined|SyntaxError/;

export function testerTier(name) {
  const key = TESTER[name] ? name : 'std';
  return { name: key, model: TESTER[key].model, effort: TESTER[key].effort };
}

export function needsTester(dir, ticket) {
  return /^L[23]$/.test(String(topicFm(dir).level ?? '')) && /^yes$/i.test(String(ticket?.tester ?? '').trim());
}

export const isDone = (status) => /^done\b/i.test(String(status ?? '').trim());

function events(dir) {
  const f = join(dir, 'ledger.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

export const testerEvents = (dir, id) => events(dir).filter((e) => TESTER_EVENTS.includes(e.type) && e.task === id);

export function testerRecord(dir, id) {
  return testerEvents(dir, id).filter((e) => e.type === 'tester.tests' || e.type === 'tester.amend').at(-1) ?? null;
}

export const lockedFiles = (dir, id) => (testerRecord(dir, id)?.files ?? []).filter((f) => f?.path);

export const redKind = (lines) => ((lines ?? []).some((l) => LOAD_RE.test(String(l))) ? 'load' : 'assert');

export function blobHash(cwd, path) {
  const r = spawnSync('git', ['hash-object', '--', path], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function lockCheck(cwd, files) {
  const broken = [];
  for (const f of files) {
    if (!existsSync(join(cwd, f.path))) broken.push({ path: f.path, why: 'missing' });
    else if (blobHash(cwd, f.path) !== f.hash) broken.push({ path: f.path, why: 'changed' });
  }
  return broken;
}

export function lockedBy(dir, id, path) {
  const norm = (p) => String(p).replace(/\\/g, '/');
  for (const t of readTickets(dir)) {
    if (t.id === id || isDone(t.status) || !needsTester(dir, t)) continue;
    if (lockedFiles(dir, t.id).some((f) => norm(f.path) === norm(path))) return t.id;
  }
  return null;
}
