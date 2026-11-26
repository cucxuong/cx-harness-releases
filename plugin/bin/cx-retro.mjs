import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { topicFile } from '../lib/topic.mjs';
import { readRetroNumbers, retroMarkdown, retroState, writeRetroNumbers } from '../lib/retroNumbers.mjs';

const USAGE = 'usage: cx-retro numbers <topic dir> [--json] [--write]';

export function run(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const [cmd, dirArg] = argv.filter((a) => !a.startsWith('--'));
  for (const f of flags) if (f !== '--json' && f !== '--write') return { exit: 2, text: `${USAGE}\n` };
  if (cmd !== 'numbers' || !dirArg) return { exit: 2, text: `${USAGE}\n` };
  const dir = resolve(dirArg);
  if (!existsSync(topicFile(dir))) return { exit: 1, text: JSON.stringify({ ok: false, error: `not a topic folder: ${dir}` }) + '\n' };
  if (flags.has('--write')) return { exit: 0, text: JSON.stringify({ ok: true, dir, ...writeRetroNumbers(dir) }) + '\n' };
  const numbers = readRetroNumbers(dir);
  if (flags.has('--json')) return { exit: 0, text: JSON.stringify({ ok: true, dir, retro: retroState(dir), numbers }) + '\n' };
  return { exit: 0, text: retroMarkdown(numbers) };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const res = run(process.argv.slice(2));
  (res.exit === 2 ? process.stderr : process.stdout).write(res.text);
  process.exitCode = res.exit;
}
