import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureServer as ensureAt } from './server-core.mjs';

export { autostartOn, pluginSource, serverEnv, spawnServer, upgradeDue } from './server-core.mjs';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function ensureServer({ root = PLUGIN_ROOT, ...rest } = {}) {
  return ensureAt({ ...rest, root });
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try {
    await ensureServer({ env: process.env });
  } catch {}
  process.exit(0);
}
