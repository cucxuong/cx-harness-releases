import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { fail } from '../lib/exec/common.mjs';
import { cmdPack } from '../lib/exec/pack.mjs';
import { cmdTests, cmdVerify } from '../lib/exec/verify.mjs';
import { cmdDone } from '../lib/exec/done.mjs';
import { cmdCheck, cmdFail, cmdStart, cmdStatus } from '../lib/exec/status.mjs';
import { cmdStopped } from '../lib/exec/stopped.mjs';
import { cmdLogInline, cmdRun } from '../lib/exec/run.mjs';
import { cmdAffected, cmdDod, cmdGate } from '../lib/exec/gate.mjs';
import { cmdClaim, cmdPostmerge } from '../lib/exec/claim.mjs';
import { cmdUsage } from '../lib/exec/usage.mjs';

export { loadModelPrompts, packKnowledge } from '../lib/exec/pack.mjs';
export { claim } from '../lib/exec/claim.mjs';

const BOOL_FLAGS = ['gate', 'json', 'backfill', 'dry-run', 'redo', 'rerun'];
const LIST_FLAGS = ['files', 'tasks', 'failed'];
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  let rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') { rest = argv.slice(i + 1); break; }
    if (!argv[i].startsWith('--')) pos.push(argv[i]);
    else if (BOOL_FLAGS.includes(argv[i].slice(2))) flags[argv[i].slice(2)] = true;
    else if (LIST_FLAGS.includes(argv[i].slice(2))) {
      const name = argv[i].slice(2);
      flags[name] ??= [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        const v = argv[++i];
        flags[name].push(...(name === 'tasks' ? v.split(',').filter(Boolean) : [v]));
      }
    } else {
      const name = argv[i].slice(2);
      const v = argv[++i];
      if (name in flags && flags[name] !== v) {
        process.stderr.write(`cx-exec: --${name} given twice with different values (${flags[name]}, ${v})\n`);
        process.exit(1);
      }
      flags[name] = v;
    }
  }
  return { pos, flags, rest };
}

const commands = {
  usage: cmdUsage, dod: cmdDod, claim: cmdClaim, postmerge: cmdPostmerge, pack: cmdPack, start: cmdStart, status: cmdStatus,
  check: cmdCheck, stopped: cmdStopped, verify: cmdVerify, tests: cmdTests, done: cmdDone, fail: cmdFail,
  'log-inline': cmdLogInline, run: cmdRun, affected: cmdAffected, gate: cmdGate,
};
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!commands[cmd]) fail(`usage: cx-exec <${Object.keys(commands).join('|')}>`);
  await commands[cmd](parseArgs(rest));
}
