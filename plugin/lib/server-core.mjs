import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from './env.mjs';
import { resolveRoot } from './root.mjs';

const START_MS = 15_000;
const EXIT_MS = 15_000;
const GONE_MS = 2_000;
const POLL_MS = 100;
const CALL_MS = 5_000;
const CONNECT_MS = 1_000;
const NODE_VERSION_MS = 5_000;
const CLAUDE_KEEP = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_OAUTH_TOKEN']);
const DROP = new Set(['CX_PLUGIN_ROOT', 'CX_SERVER_PORT', 'CX_SERVER_TOKEN', 'CX_HOME']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const homeOf = (env) => resolveRoot(env).root;
const rootKey = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const childHome = (env) => (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
const pinsHome = (env, home) => Boolean(env.CX_HOME) || rootKey(resolveRoot(env, process.platform, childHome(env)).root) !== rootKey(home);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function serverEnv(env, home) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const u = k.toUpperCase();
    if (u.startsWith('CLAUDE') && !CLAUDE_KEEP.has(u)) continue;
    if (u.startsWith('CX_SESSION') || DROP.has(u)) continue;
    out[k] = v;
  }
  if (pinsHome(env, home)) out.CX_HOME = home;
  return out;
}

function envFile(env) {
  try {
    return parseEnv(readFileSync(join(homeOf(env), 'env'), 'utf8'));
  } catch {
    return {};
  }
}

export function pluginSource(env) {
  const configDir = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const src = readJson(join(configDir, 'plugins', 'known_marketplaces.json'))?.['cx-super']?.source;
  if (!src || typeof src !== 'object') return null;
  if (src.source === 'directory') {
    if (typeof src.path === 'string' && rootKey(src.path) === rootKey(join(homeOf(env), 'plugin', 'marketplace'))) return 'app';
    return 'other';
  }
  if (src.source === 'github') return 'github';
  if (src.source === 'git' && typeof src.url === 'string') {
    try {
      if (new URL(src.url).hostname.toLowerCase() === 'github.com') return 'github';
    } catch {}
    return 'git';
  }
  return 'other';
}

export function appCopy(env) {
  return existsSync(join(homeOf(env), 'plugin', 'marketplace', '.claude-plugin', 'marketplace.json')) && pluginSource(env) === 'app';
}

export function autostartOn(env) {
  const file = envFile(env);
  const explicit = env.CX_SERVER_AUTOSTART ?? file.CX_SERVER_AUTOSTART;
  if (explicit === 'on') return true;
  if (explicit === 'off') return false;
  if (appCopy(env)) return false;
  const source = pluginSource(env);
  return source === 'github' || source === 'git';
}

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  return { main: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

function cmpPart(a, b) {
  const na = /^\d+$/.test(a);
  const nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na) return -1;
  if (nb) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function cmpSemver(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.main[i] !== y.main[i]) return x.main[i] - y.main[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const c = cmpPart(x.pre[i], y.pre[i]);
    if (c) return c;
  }
  return x.pre.length - y.pre.length;
}

const lockPath = (home) => join(home, 'app', 'server.lock');
const pluginVersion = (root) => readJson(join(root, '.claude-plugin', 'plugin.json'))?.version;
const bundleVersion = (root) => readJson(join(root, 'server', 'version.json'))?.version;

export function upgradeDue(home, root) {
  const lock = readJson(lockPath(home));
  if (!lock || lock.origin !== 'plugin' || !alive(lock.pid) || typeof lock.root !== 'string') return false;
  if (rootKey(lock.root) === rootKey(root)) {
    const mine = bundleVersion(root);
    return typeof mine === 'string' && lock.version !== mine;
  }
  const mine = pluginVersion(root);
  if (typeof mine !== 'string' || !parseVersion(mine)) return false;
  const theirs = pluginVersion(lock.root);
  if (typeof theirs !== 'string') return true;
  return cmpSemver(mine, theirs) > 0;
}

function accepts(path) {
  return new Promise((r) => {
    let s;
    const done = (ok) => {
      clearTimeout(t);
      s.destroy();
      r(ok);
    };
    const t = setTimeout(() => done(false), CONNECT_MS);
    try {
      s = connect(path);
    } catch {
      clearTimeout(t);
      r(false);
      return;
    }
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

async function running(home) {
  const b = readJson(join(home, 'app', 'bridge.json'));
  if (!b || typeof b.path !== 'string' || !alive(b.pid)) return null;
  return (await accepts(b.path)) ? b : null;
}

async function untilExit(pid, ms) {
  for (const end = Date.now() + ms; alive(pid); await sleep(POLL_MS)) if (Date.now() >= end) return false;
  return true;
}

export function spawnServer({ env, home, entry, node }) {
  const logs = join(home, 'logs');
  mkdirSync(logs, { recursive: true });
  const fd = openSync(join(logs, 'server-start.log'), 'a');
  let child;
  try {
    const own = serverEnv(env, home);
    child = spawn(node, [entry, '--keep-alive', ...(own.CX_HOME ? ['--home', home] : [])], { detached: true, windowsHide: true, cwd: home, env: own, stdio: ['ignore', 'ignore', fd] });
  } finally {
    closeSync(fd);
  }
  child.unref();
  return child;
}

async function start(env, home, entry, timeoutMs, node) {
  const t0 = Date.now();
  const log = join(home, 'logs', 'server-start.log');
  const child = spawnServer({ env, home, entry, node });
  child.on('error', () => {});
  for (const end = t0 + timeoutMs; Date.now() < end; await sleep(POLL_MS)) {
    const b = await running(home);
    if (b) return { started: true, ms: Date.now() - t0, pid: b.pid };
  }
  throw new Error(`cx-server did not start in ${timeoutMs / 1000} s (see ${log})`);
}

async function startOrReuse(env, home, entry, timeoutMs, node) {
  if (await running(home)) return { started: false, reason: 'running' };
  return start(env, home, entry, timeoutMs, node);
}

function rpcClient(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    const waits = new Map();
    let id = 0;
    const fail = (err) => {
      for (const w of waits.values()) w.reject(err);
      waits.clear();
    };
    const t = setTimeout(() => {
      ws.close();
      rej(new Error('server did not answer in 5 s'));
    }, CALL_MS);
    ws.addEventListener('open', () => {
      clearTimeout(t);
      res({
        call(method, params) {
          return new Promise((ok, no) => {
            const n = ++id;
            const timer = setTimeout(() => {
              waits.delete(n);
              no(new Error(`${method} did not answer in 5 s`));
            }, CALL_MS);
            waits.set(n, {
              resolve: (v) => {
                clearTimeout(timer);
                ok(v);
              },
              reject: (e) => {
                clearTimeout(timer);
                no(e);
              },
            });
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: n, method, ...(params === undefined ? {} : { params }) }));
          });
        },
        close: () => ws.close(),
      });
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const w = waits.get(msg?.id);
      if (!w) return;
      waits.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message ?? 'rpc error'));
      else w.resolve(msg.result);
    });
    ws.addEventListener('error', () => {
      clearTimeout(t);
      const err = new Error('cannot reach the server');
      fail(err);
      rej(err);
    });
    ws.addEventListener('close', () => {
      clearTimeout(t);
      const err = new Error('the server closed the connection');
      fail(err);
      rej(err);
    });
  });
}

async function upgrade(env, home, root, entry, timeoutMs, node) {
  const t0 = Date.now();
  if (typeof WebSocket !== 'function') return { upgraded: false, reason: 'no WebSocket in this node' };
  const lock = readJson(lockPath(home));
  const info = readJson(join(home, 'app', 'server.json'));
  if (!lock || !info || info.pid !== lock.pid || !Number.isInteger(info.port)) return { upgraded: false, reason: 'server.json does not match server.lock' };
  let answer;
  try {
    const rpc = await rpcClient(`ws://127.0.0.1:${info.port}`);
    try {
      await rpc.call('hello', { token: info.token, protocol: 1, client: { kind: 'cli', version: 'plugin' } });
      answer = await rpc.call('server:restart');
    } finally {
      rpc.close();
    }
  } catch (e) {
    if (await untilExit(lock.pid, GONE_MS)) return startOrReuse(env, home, entry, timeoutMs, node);
    return { upgraded: false, reason: e?.message ?? String(e) };
  }
  if (!answer?.restarting && !Array.isArray(answer?.busy)) return { upgraded: false, reason: answer?.reason ?? 'restart refused' };
  if (!answer.restarting && answer.busy.length) return { upgraded: false, busy: answer.busy };
  if (!(await untilExit(lock.pid, EXIT_MS))) return { upgraded: false, reason: `old server pid ${lock.pid} did not exit in 15 s` };
  if (!answer.restarting) return startOrReuse(env, home, entry, timeoutMs, node);
  await start(env, home, entry, timeoutMs, node);
  return { upgraded: true, from: lock.version, to: bundleVersion(root), started: true, ms: Date.now() - t0 };
}

function nodeVersionOf(node) {
  if (node === process.execPath) return process.version;
  try {
    return spawnSync(node, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: NODE_VERSION_MS }).stdout?.trim() ?? '';
  } catch {
    return '';
  }
}

export async function ensureServer({ env = process.env, root, timeoutMs = START_MS, node = process.execPath, nodeVersion }) {
  const home = homeOf(env);
  const entry = join(root, 'server', 'cx-server.js');
  if (!existsSync(entry)) return { started: false, reason: 'no server bundle' };
  const version = nodeVersion ?? nodeVersionOf(node);
  const major = parseVersion(version)?.main[0];
  if (major === undefined) throw new Error(`cannot read the node version of ${node}: the cx server needs node 22 or newer`);
  if (major < 22) throw new Error(`node ${version} is older than 22: the cx server needs node 22 or newer`);
  if (upgradeDue(home, root)) return upgrade(env, home, root, entry, timeoutMs, node);
  return startOrReuse(env, home, entry, timeoutMs, node);
}
