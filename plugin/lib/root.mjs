import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const pointerIn = (win, other) => (env = process.env, platform = process.platform, home = homedir()) =>
  platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), win, 'location.json')
    : join(env.XDG_CONFIG_HOME || join(home, '.config'), other, 'location.json');

export const pointerPath = pointerIn('CX Super', 'cx-super');
export const olderPointerPath = pointerIn('CX Harness', 'cx-harness');

export function defaultRoot(home = homedir()) {
  const next = resolve(home, '.cx-super');
  const older = resolve(home, '.cx-harness');
  return !existsSync(next) && existsSync(older) ? older : next;
}

export function resolveRoot(env = process.env, platform = process.platform, home = homedir()) {
  if (env.CX_HOME) return { root: resolve(env.CX_HOME), source: 'env' };
  const fallback = { root: defaultRoot(home), source: 'default' };
  let file = pointerPath(env, platform, home);
  if (!existsSync(file)) file = olderPointerPath(env, platform, home);
  if (!existsSync(file)) return fallback;
  try {
    const root = JSON.parse(readFileSync(file, 'utf8'))?.root;
    if (typeof root !== 'string' || !isAbsolute(root) || !statSync(root).isDirectory()) throw new Error('root is not an absolute existing directory');
    return { root: resolve(root), source: 'pointer' };
  } catch (e) {
    return { ...fallback, warning: `invalid location pointer ${file}: ${e?.message ?? e}; using default` };
  }
}
