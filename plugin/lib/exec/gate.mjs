import { spawnSync } from 'node:child_process';
import { topicText } from '../topic.mjs';
import { NEXT } from '../next.mjs';
import { affectedFiles, evidenceConf, fill, readE2eMap, reopenTasks, repoRel, selectSpecs } from '../evidence.mjs';
import { dod, dodLines } from '../dod.mjs';
import { codeDir, fail, out, specDir, ticketOrFail, workDir } from './common.mjs';

function evidenceSetup(dir, flags) {
  const conf = evidenceConf(topicText(dir)).conf ?? {};
  const cwd = workDir(dir, flags);
  let map = null;
  if (conf.e2e && conf.e2eMap) {
    try { map = readE2eMap(cwd, conf.e2eMap); } catch (e) { fail(e.message); }
  }
  return { conf, cwd, map };
}

const e2eFor = ({ conf, map }, files) =>
  !conf.e2e ? { specs: [], all_e2e: false } : !map ? { specs: [], all_e2e: files.length > 0 } : selectSpecs(map, files);

function inRepo(cwd, paths) {
  return paths.flatMap((p) => {
    const r = repoRel(cwd, p);
    if (r === null) process.stderr.write(`cx-exec: ${p} is outside the repo ${cwd}, skipped\n`);
    return r === null ? [] : [r];
  });
}

function fillOrFail(template, key, paths) {
  try { return fill(template, key, paths); } catch (e) { fail(e.message); }
}

export function cmdAffected({ pos, flags }) {
  const [dirArg] = pos;
  if (!dirArg || !flags.files?.length) fail('usage: affected <spec-dir> --files <path...> [--repo <path>]');
  const dir = specDir(dirArg, flags);
  const setup = evidenceSetup(dir, flags);
  const files = inRepo(setup.cwd, flags.files);
  const tests = setup.conf.testAffected ? affectedFiles(setup.cwd, files) : [];
  const command = tests.length ? fillOrFail(setup.conf.testAffected, 'files', tests) : null;
  out({ command, ...e2eFor(setup, files) });
}

export function cmdGate({ pos, flags }) {
  const [dirArg] = pos;
  if (!dirArg || !flags.tasks?.length || flags.failed?.length === 0) fail('usage: gate <spec-dir> --tasks <id...> [--failed <spec file...>] [--repo <path>]');
  const dir = specDir(dirArg, flags);
  const setup = evidenceSetup(dir, flags);
  const taskFiles = new Map();
  for (const id of flags.tasks) {
    const row = ticketOrFail(dir, id);
    const sha = /^done \(([0-9a-f]{4,40})\)$/i.exec(row.status)?.[1];
    if (!sha) fail(`task ${id} has no done commit (status: ${row.status})`);
    const r = spawnSync('git', ['diff-tree', '-z', '--no-commit-id', '--name-only', '-r', '--root', sha], { windowsHide: true, cwd: setup.cwd, encoding: 'utf8' });
    if (r.status !== 0) fail(`git diff-tree ${sha} (${id}): ${r.stderr.trim()}`);
    taskFiles.set(id, r.stdout.split('\0').filter(Boolean));
  }
  if (flags.failed) {
    out({ reopen: setup.map ? reopenTasks(setup.map, taskFiles, inRepo(setup.cwd, flags.failed)) : [...taskFiles.keys()], next: NEXT.gateReopen });
    return;
  }
  const { specs, all_e2e } = e2eFor(setup, [...new Set([...taskFiles.values()].flat())]);
  const commands = [];
  if (setup.conf.testFull) commands.push(setup.conf.testFull);
  if (all_e2e || specs.length) commands.push(fillOrFail(setup.conf.e2e, 'specs', all_e2e ? [] : specs));
  out({ commands, next: commands.length ? NEXT.gateRun : NEXT.gateNone });
}

export function cmdDod({ pos, flags }) {
  const [dirArg] = pos;
  if (!dirArg) fail('usage: dod <spec-dir> [--ticket <id>] [--repo <path>] [--json]');
  const dir = specDir(dirArg, flags);
  const repo = codeDir(dir, flags);
  let result;
  try { result = dod(dir, { ticket: flags.ticket, repo }); } catch (e) { fail(e.message); }
  if (flags.json) out({ ok: result.ok, level: result.level, repo, tickets: result.tickets, topic: result.topic });
  else process.stdout.write(dodLines(result).join('\n') + '\n');
  if (!result.ok) process.exit(1);
}
