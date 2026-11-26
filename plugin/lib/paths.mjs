import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { resolveRoot } from './root.mjs';

export { defaultRoot, olderPointerPath, pointerPath, resolveRoot } from './root.mjs';

const win = () => process.platform === 'win32';

let warned = false;
function resolveWarn() {
  const r = resolveRoot();
  if (r.warning && !warned) {
    warned = true;
    process.stderr.write(`cx: ${r.warning}\n`);
  }
  return r;
}

export const cxHomeSource = () => resolveWarn().source;

export const cxHome = () => resolveWarn().root;

export function normPath(p) {
  let n = resolve(p);
  while (n.length > 1 && n.endsWith(sep) && !/^[A-Za-z]:\$/.test(n)) n = n.slice(0, -1);
  return n;
}

const key = (p) => (win() ? normPath(p).toLowerCase() : normPath(p));

export function samePath(a, b) {
  return key(a) === key(b);
}

export function isInside(child, parent) {
  const c = key(child);
  const p = key(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

export const configDirOf = (env = process.env) => normPath(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
