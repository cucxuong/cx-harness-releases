import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'fetch' || cmd === 'gemini') {
  process.stdout.write(readFileSync(join(here, 'out', `${cmd}.json`), 'utf8'));
  process.exit(0);
}
if (cmd === 'search') {
  process.stdout.write(JSON.stringify({ ok: false, error: 'search is offline in this eval' }) + '\n');
  process.exit(1);
}
const r = spawnSync(process.execPath, [join(here, '..', '.cx-plugin', 'bin', 'cx-video.mjs'), cmd, ...rest], { stdio: 'inherit' });
process.exit(r.status ?? 1);
