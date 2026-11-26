import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { LOCK_ENV, acquireRunLock, waitRunLockFree } from '../runLock.mjs';
import { appendGreen, covered, devMoveCovered, e2eOfParts, runFolder, splitParts, treeOf } from '../runRecord.mjs';
import { gateSummary, gateSummaryOfFile } from '../gateSummary.mjs';
import { append as appendLedger } from '../ledger.mjs';
import { cxHome, normPath } from '../paths.mjs';
import { resolve as resolveDecision } from '../decide.mjs';
import { projectPath, resolveProject } from '../project.mjs';
import { cachedRun, contentKey, shellQuote } from '../evidence.mjs';
import { fail, out, readUsage, specDir, ticketOrFail, workDir } from './common.mjs';

function runRecord(dir, id, pid) {
  return join(dir, 'evidence', 'runs', `${id}-${pid}.json`);
}

export function cmdLogInline({ flags }) {
  const { cmd, exit } = flags;
  if (!cmd || !/^\d+$/.test(exit ?? '')) {
    process.stderr.write('cx-exec: usage: log-inline --cmd <command> --exit <n> [--decision <id>] [--project w]\n');
    process.exit(2);
  }
  const code = Number(exit);
  let ws = null;
  if (flags.project) {
    ws = projectPath(flags.project);
    if (!ws) fail(`unknown project: ${flags.project}`);
  } else ws = resolveProject({ cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID })?.path;
  ws = ws ? normPath(ws) : undefined;
  const ev = { type: 'task.end', kind: 'inline', level: 'L1', command: cmd, exit: code };
  if (flags.transcript) {
    ev.usage = readUsage(flags.transcript);
    if (flags.model) ev.model = flags.model;
    if (flags.effort) ev.effort = flags.effort;
  }
  appendLedger(join(ws || cxHome(), 'ledger', 'events.jsonl'), ev);
  if (flags.decision) resolveDecision(flags.decision, 'L1-inline', ws);
  out({ ok: true, ...ev });
}

export async function cmdRun({ pos, flags, rest }) {
  const [dirArg, id] = pos;
  if (!dirArg || !id || !rest.length) fail(
    'usage: run <spec-dir> <task-id> [--gate] [--repo <path>] -- "<shell command>" | <arg...>  (one arg: shell command as is, e.g. -- "npm test -- --x"; several: each arg quoted)');
  const dir = specDir(dirArg, flags);
  ticketOrFail(dir, id);
  const cwd = workDir(dir, flags);
  const command = rest.length === 1 ? rest[0] : rest.map(shellQuote).join(' ');
  const ledger = join(dir, 'ledger.jsonl');
  const t0 = Date.now();
  const key = contentKey(cwd, command);
  const hit = cachedRun(ledger, key, command);
  const gate = flags.gate === true;
  let exit = 0;
  let signal = null;
  let prior = null;
  let across = null;
  let log = null;
  let waited = null;
  if (hit) process.stderr.write(`cx-exec run: cached pass of ${hit.task} at ${hit.ts}, not run again\n`);
  else {
    const skipWait = gate || process.env.CX_FULL_LOCK_WAITED === '1' || process.env.NODE_TEST_CONTEXT || process.env.VITEST;
    if (!skipWait) {
      const w = await waitRunLockFree(`${basename(dir)}/${id}`);
      if (w.waitedMs > 0) waited = Math.round(w.waitedMs / 10) / 100;
      if (w.gaveUp) process.stderr.write(`cx-exec run: gave up waiting for the full-run lock after ${Math.round(w.waitedMs / 1000)} s, runs without the lock\n`);
    }
    const runFile = runRecord(dir, id, process.pid);
    mkdirSync(dirname(runFile), { recursive: true });
    writeFileSync(runFile, JSON.stringify({ task: id, pid: process.pid, command, cwd, ts: new Date().toISOString() }));
    let lock = null;
    if (flags.gate === true) {
      try {
        lock = await acquireRunLock(`${basename(dir)}/${id}`, { command, cwd });
      } catch (e) {
        if (e?.code !== 75) throw e;
        rmSync(runFile, { force: true });
        appendLedger(ledger, { type: 'evidence.wait', task: id, command, holder: e.holder, waited: Math.round((e.waitedMs ?? 0) / 10) / 100 });
        process.stderr.write(`cx-exec run: ${e.message}\n`);
        process.exitCode = 75;
        return;
      }
    }
    const folder = gate ? runFolder(cwd) : null;
    const parts = folder ? splitParts(command, folder.root, folder.start) : [];
    const tree = folder ? treeOf(cwd) : null;
    const reusable = !parts.some((p) => /(^|[\s/\\])local-pr\.mjs(\s|$)/.test(p.text));
    const req = { parts, e2e: e2eOfParts(parts), golden: false };
    prior = tree && reusable ? covered(cwd, tree, req) : null;
    if (gate && !prior && tree && reusable && req.e2e) {
      const plain = parts.filter((p) => !p.e2e);
      across = !plain.length || covered(cwd, tree, { parts: plain, e2e: null, golden: false }) ? devMoveCovered(cwd, tree, req) : null;
      prior = across?.record ?? null;
    }
    if (prior) {
      rmSync(runFile, { force: true });
      lock?.release();
      const on = String(prior.commit ?? '').slice(0, 7);
      process.stderr.write(across
        ? `cx-exec run: e2e green on ${on} at ${prior.ts} by ${prior.source}, reused across a dev move: ${across.files.length} files came from the base, none related; not run again\n`
        : `cx-exec run: green run of this tree at ${prior.ts} by ${prior.source} on ${on} covers it, not run again\n`);
    } else {
      if (gate) {
        log = join(dir, 'evidence', 'runs', `${new Date().toISOString().replace(/[:.]/g, '-')}-${id}.log`);
      }
      const r = runGated(command, cwd, lock, runFile, log);
      signal = r.signal;
      exit = r.exit;
      if (exit === 0 && !signal && tree && treeOf(cwd) === tree) {
        const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true });
        appendGreen(cwd, { commit: head.status === 0 ? head.stdout.trim() : null, tree, source: `cx-exec ${basename(dir)}/${id}`, parts, e2e: e2eOfParts(parts), golden: false });
      }
    }
  }
  const seconds = Math.round((Date.now() - t0) / 10) / 100;
  appendLedger(ledger, {
    type: 'evidence.run', task: id, command, exit, seconds, key, cached: Boolean(hit || prior), gate,
    ...(hit && { from_task: hit.task }), ...(prior && { from_ts: prior.ts, from_source: prior.source }), ...(across && { across: String(prior.commit || prior.tree) }),
    ...(signal && { signal }), ...(log && { log }), ...(waited && { waited }),
  });
  if (gate) {
    const opts = { exit, seconds, log: log ? normPath(log) : null, cached: Boolean(hit || prior) };
    let summary;
    try {
      summary = log && existsSync(log) ? gateSummaryOfFile(log, opts) : gateSummary('', opts);
    } catch (e) {
      summary = `exit ${exit} in ${seconds} s\nsummary failed: ${e.message}${log ? `\nlog: ${opts.log}` : ''}`;
    }
    process.stdout.write(`${summary}\n`);
  } else process.stderr.write(`cx-exec run: exit ${exit} in ${seconds} s${hit || prior ? ' (cached)' : ''}${key ? '' : ' (no content key: not a git work tree)'}\n`);
  process.exitCode = exit;
}

function runGated(command, cwd, lock, runFile, log) {
  let r;
  let fd = null;
  try {
    if (log) {
      mkdirSync(dirname(log), { recursive: true });
      fd = openSync(log, 'w');
    }
    const env = lock ? { ...process.env, [LOCK_ENV]: lock.token } : { ...process.env, CX_FULL_LOCK_WAITED: '1' };
    r = spawnSync(command, { cwd, shell: true, stdio: fd === null ? 'inherit' : ['inherit', fd, fd], env });
  } finally {
    if (fd !== null) closeSync(fd);
    rmSync(runFile, { force: true });
    lock?.release();
  }
  if (r.error) process.stderr.write(`cx-exec run: ${r.error.message}\n`);
  if (r.signal) process.stderr.write(`cx-exec run: killed by ${r.signal}\n`);
  return { exit: r.status ?? 1, signal: r.signal };
}
