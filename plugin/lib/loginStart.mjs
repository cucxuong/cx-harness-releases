import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInside, resolveRoot } from './paths.mjs';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'CXSuperServer';
export const LAUNCHER = 'server-launch.mjs';

export function regGuardFails(env = process.env) {
  return Boolean(env.CX_SETUP_REG) && !isInside(resolveRoot(env).root, tmpdir());
}

export function runReg(args) {
  const fake = process.env.CX_SETUP_REG;
  if (regGuardFails(process.env)) {
    throw new Error(`CX_SETUP_REG is set but CX_HOME ${resolveRoot(process.env).root} is not under ${tmpdir()}: refusing to touch the registry`);
  }
  const r = fake
    ? spawnSync(process.execPath, [fake, ...args], { encoding: 'utf8', windowsHide: true, input: '' })
    : spawnSync('reg', args, { encoding: 'utf8', windowsHide: true, input: '' });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function launcherText(config, home) {
  return `import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CLAUDE_CONFIG_DIR = ${JSON.stringify(config)};
const CX_HOME = ${JSON.stringify(home)};

try {
  const all = JSON.parse(readFileSync(join(CLAUDE_CONFIG_DIR, 'plugins', 'installed_plugins.json'), 'utf8'))?.plugins?.['cx@cx-super'];
  const list = Array.isArray(all) ? all.filter((e) => e && typeof e.installPath === 'string') : [];
  const dir = (list.find((e) => e.scope === 'user') ?? list[0])?.installPath;
  const start = dir && join(dir, 'lib', 'server-start.mjs');
  if (start && existsSync(start) && existsSync(join(dir, 'server', 'cx-server.js'))) {
    const m = await import(pathToFileURL(start).href);
    await m.ensureServer({ env: { ...process.env, CX_HOME, CLAUDE_CONFIG_DIR } });
  }
} catch {}
process.exit(0);
`;
}

export function enableLoginStart({ data, node = process.execPath, env = process.env, reg = runReg }) {
  const launcher = join(data, LAUNCHER);
  const config = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  mkdirSync(data, { recursive: true });
  writeFileSync(launcher, launcherText(config, resolveRoot(env).root));
  const value = `conhost.exe --headless "${node}" "${launcher}"`;
  const r = reg(['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', value, '/f']);
  if (r.code !== 0) {
    rmSync(launcher, { force: true });
    throw new Error(`reg add failed: ${r.out.trim()}`);
  }
  return { launcher, value };
}

export function disableLoginStart({ data, reg = runReg }) {
  const launcher = join(data, LAUNCHER);
  const had = existsSync(launcher);
  const r = reg(['delete', RUN_KEY, '/v', RUN_VALUE, '/f']);
  if (r.code !== 0 && reg(['query', RUN_KEY, '/v', RUN_VALUE]).code === 0) throw new Error(`reg delete failed: ${r.out.trim()}`);
  rmSync(launcher, { force: true });
  return { removed: r.code === 0 || had };
}

export function loginStartState({ data, reg = runReg }) {
  const r = reg(['query', RUN_KEY, '/v', RUN_VALUE]);
  const m = r.code === 0 ? new RegExp(`^\\s*${RUN_VALUE}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'm').exec(r.out) : null;
  if (!m) return { on: false, stale: false, value: null };
  const launcher = /"([^"]+)"$/.exec(m[1])?.[1] ?? join(data, LAUNCHER);
  return { on: true, stale: !existsSync(launcher), value: m[1] };
}
