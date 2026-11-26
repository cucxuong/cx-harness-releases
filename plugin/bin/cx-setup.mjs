import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cxHome, cxHomeSource, samePath } from '../lib/paths.mjs';
import { parseEnv } from '../lib/env.mjs';
import { autostartOn, pluginSource } from '../lib/server-core.mjs';
import { disableLoginStart, enableLoginStart, loginStartState, regGuardFails } from '../lib/loginStart.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const ENV_EXAMPLE = join(HERE, '..', 'templates', 'project', 'default', '.env.example');
const STATUSLINE = join(HERE, 'cx-statusline.mjs');
const CX_APP = join(HERE, 'cx-super.mjs');
const FOLDERS = ['state/sessions', 'templates'];
const SETTINGS_KEYS = ['askUserQuestionTimeout', 'permissions.defaultMode', 'statusLine', 'permissions.allow', 'mcp.deny'];
export const KEYS = [...SETTINGS_KEYS, 'cxHome', 'env', 'profile', 'autostart', 'loginStart'];
const SHARE_ENV = { CX_JEV: 'off', CX_NOTIFY: 'desktop', CX_EGRESS: 'strict' };

const settingsFile = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
const profileKey = (dir) => {
  const k = resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? k.toLowerCase() : k;
};
const denyFile = () => join(cxHome(), 'app', 'mcp-deny.json');
function readDenyRecord() {
  try {
    const r = JSON.parse(readFileSync(denyFile(), 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {};
  }
}
function writeDenyRecord(rec) {
  mkdirSync(dirname(denyFile()), { recursive: true });
  const tmp = `${denyFile()}.cx-tmp-${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
    renameSync(tmp, denyFile());
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
const SERVER_RE = /^[A-Za-z0-9_-]+$/;
function mcpRequest(flags) {
  if (flags['mcp-off'] !== undefined && flags['mcp-on'] !== undefined) fail('use only one of --mcp-off, --mcp-on');
  const server = flags['mcp-off'] ?? flags['mcp-on'];
  if (server === undefined) return null;
  if (!SERVER_RE.test(server)) fail('invalid MCP server name: ' + server);
  return { off: flags['mcp-off'] !== undefined, entry: 'mcp__' + server, server };
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
function fail(msg) {
  process.stderr.write(`cx-setup: ${msg}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

function readSettings(file) {
  if (!existsSync(file)) return {};
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'));
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('not an object');
    return s;
  } catch (e) {
    fail(`cannot parse ${file}: ${e.message}`);
  }
}

const appAllowRule = () => `Bash(node ${/\s/.test(CX_APP) ? `"${CX_APP}"` : CX_APP}:*)`;
const statusCommand = () => `node ${/\s/.test(STATUSLINE) ? `"${STATUSLINE}"` : STATUSLINE}`;

function buildPlan(flags) {
  const file = settingsFile();
  const s = readSettings(file);
  const items = [];
  const timeout = '5m';
  if (s.askUserQuestionTimeout !== timeout) {
    items.push({ key: 'askUserQuestionTimeout', action: s.askUserQuestionTimeout === undefined ? 'add' : 'change', current: s.askUserQuestionTimeout ?? null, proposed: timeout, recommended: true });
  }
  const mode = s.permissions?.defaultMode;
  if (mode !== 'auto') {
    const bypass = mode === 'bypassPermissions';
    items.push({
      key: 'permissions.defaultMode', action: mode === undefined ? 'add' : 'change', current: mode ?? null, proposed: 'auto',
      recommended: !bypass,
      ...(bypass ? { note: 'current mode is bypassPermissions (no prompts at all); auto adds classifier checks and may prompt, so it is a step back in speed. Not recommended by default.' } : {}),
    });
  }
  const cmd = statusCommand();
  const cur = s.statusLine?.command;
  if (cur !== cmd || s.statusLine?.type !== 'command') {
    const foreign = s.statusLine !== undefined && !/cx-statusline\.mjs/.test(cur ?? '');
    items.push({
      key: 'statusLine', action: s.statusLine === undefined ? 'add' : 'change', current: s.statusLine ?? null,
      proposed: { type: 'command', command: cmd }, recommended: !foreign,
      ...(foreign ? { note: 'replaces your existing status line' } : {}),
    });
  }
  const rule = appAllowRule();
  if (!(s.permissions?.allow ?? []).includes(rule)) {
    items.push({ key: 'permissions.allow', action: 'add', current: s.permissions?.allow ?? null, proposed: rule, recommended: true });
  }
  const missing = FOLDERS.filter((f) => !existsSync(join(cxHome(), f)));
  if (missing.length) items.push({ key: 'cxHome', action: 'add', proposed: missing.map((f) => join(cxHome(), f)), recommended: true });
  if (!existsSync(join(cxHome(), 'env')) && existsSync(ENV_EXAMPLE)) {
    items.push({ key: 'env', action: 'add', proposed: join(cxHome(), 'env'), from: ENV_EXAMPLE, recommended: true });
  }
  if (flags.profile !== undefined && flags.profile !== 'share') fail('unknown profile: ' + flags.profile);
  if (flags.profile === 'share') {
    const envFile = join(cxHome(), 'env');
    const have = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
    const need = Object.entries(SHARE_ENV).filter(([k, v]) => !have.split(/\r?\n/).includes(k + '=' + v));
    if (need.length) items.push({ key: 'profile', action: 'set', proposed: Object.fromEntries(need), file: envFile, recommended: true });
  }
  const mcp = mcpRequest(flags);
  if (mcp) {
    if (s.permissions?.deny !== undefined && !Array.isArray(s.permissions.deny)) fail(`permissions.deny in ${file} is not an array; fix it by hand first`);
    const cur = s.permissions?.deny ?? [];
    const mine = readDenyRecord()[profileKey(dirname(file))] ?? [];
    if (mcp.off && !cur.includes(mcp.entry)) {
      items.push({ key: 'mcp.deny', action: 'add', server: mcp.server, current: cur, proposed: [...cur, mcp.entry], recommended: false });
    } else if (!mcp.off && cur.includes(mcp.entry) && mine.includes(mcp.entry)) {
      items.push({ key: 'mcp.deny', action: 'remove', server: mcp.server, current: cur, proposed: cur.filter((e) => e !== mcp.entry), recommended: false });
    }
  }
  const server = serverItem();
  items.push(server);
  if (!server.autostart.on) {
    items.push({ key: 'autostart', action: 'set', proposed: 'CX_SERVER_AUTOSTART=on', file: join(cxHome(), 'env'), recommended: server.source !== 'app' });
  }
  if (flags.data !== undefined) items.push({ key: 'loginStart', action: 'set', data: flags.data, ...planLoginState(flags.data), recommended: false });
  return { settingsPath: file, cxHome: cxHome(), root: cxHome(), source: cxHomeSource(), leftover: leftoverHome(), items };
}

function planLoginState(data) {
  if (regGuardFails()) return { on: false, stale: false, value: null };
  return loginStartState({ data });
}

function serverItem() {
  const env = process.env;
  let fileValue;
  try {
    fileValue = parseEnv(readFileSync(join(cxHome(), 'env'), 'utf8')).CX_SERVER_AUTOSTART;
  } catch {}
  const explicit = env.CX_SERVER_AUTOSTART ?? fileValue;
  const from = explicit !== 'on' && explicit !== 'off' ? 'default' : env.CX_SERVER_AUTOSTART !== undefined ? 'env' : 'file';
  const ok = Number(process.versions.node.split('.')[0]) >= 22;
  const missing = [];
  if (!ok) missing.push(`node ${process.version} is older than 22`);
  if (!existsSync(join(PLUGIN_ROOT, 'server', 'cx-server.js'))) missing.push(`no server bundle in ${PLUGIN_ROOT}`);
  return {
    key: 'server', action: 'show', source: pluginSource(env) ?? 'none',
    autostart: { on: autostartOn(env), from }, node: { version: process.version, ok }, missing,
  };
}

function setEnvLines(file, pairs) {
  mkdirSync(dirname(file), { recursive: true });
  let lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(pairs)) {
    lines = lines.filter((l) => !new RegExp('^\\s*#?\\s*' + k + '=').test(l));
    lines.push(k + '=' + v);
  }
  writeFileSync(file, lines.filter((l, n) => l || n < lines.length - 1).join('\n') + '\n');
}

function leftoverHome() {
  if (cxHomeSource() !== 'default') return null;
  const older = join(homedir(), '.cx-harness');
  if (!existsSync(older) || samePath(cxHome(), older)) return null;
  return { path: older, note: `older data folder left next to ${cxHome()}; not merged or deleted. Move anything you still need, then remove it yourself.` };
}

function cmdPlan({ flags }) {
  out({ mode: 'plan', ...buildPlan(flags) });
}

function cmdApply({ flags }) {
  if (!flags.only) fail('apply requires --only <keys> (comma separated)');
  const only = flags.only.split(',').map((k) => k.trim()).filter(Boolean);
  const bad = only.filter((k) => !KEYS.includes(k));
  if (bad.length) fail(`unknown keys: ${bad.join(', ')}. valid: ${KEYS.join(', ')}`);
  if (only.includes('loginStart') && !flags.data) fail('loginStart needs --data <dir>');
  const plan = buildPlan(flags);
  const todo = plan.items.filter((i) => only.includes(i.key));
  const applied = [];
  const file = plan.settingsPath;
  const sItems = todo.filter((i) => SETTINGS_KEYS.includes(i.key));
  let backup = null;
  const hadSettings = existsSync(file);
  if (sItems.length) {
    const s = readSettings(file);
    if (existsSync(file)) {
      backup = `${file}.cx-bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      copyFileSync(file, backup);
    }
    for (const i of sItems) {
      if (i.key === 'permissions.defaultMode') s.permissions = { ...(s.permissions ?? {}), defaultMode: i.proposed };
      else if (i.key === 'permissions.allow') s.permissions = { ...(s.permissions ?? {}), allow: [...(s.permissions?.allow ?? []), i.proposed] };
      else if (i.key === 'mcp.deny') s.permissions = { ...(s.permissions ?? {}), deny: i.proposed };
      else s[i.key] = i.proposed;
      applied.push(i.key);
    }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.cx-tmp-${process.pid}`;
    try {
      writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }
  for (const i of todo.filter((x) => x.key === 'mcp.deny')) {
    try {
      const rec = readDenyRecord();
      const key = profileKey(dirname(file));
      const entry = 'mcp__' + i.server;
      const mine = (rec[key] ?? []).filter((e) => e !== entry);
      rec[key] = i.action === 'add' ? [...mine, entry] : mine;
      writeDenyRecord(rec);
    } catch (e) {
      if (backup) copyFileSync(backup, file);
      else if (!hadSettings) rmSync(file, { force: true });
      fail(`cannot record the MCP deny entry (${e.message}); settings.json restored`);
    }
  }
  for (const i of todo) {
    if (i.key === 'mcp.deny') continue;
    if (i.key === 'cxHome') {
      for (const d of i.proposed) mkdirSync(d, { recursive: true });
      applied.push('cxHome');
    } else if (i.key === 'env') {
      mkdirSync(cxHome(), { recursive: true });
      copyFileSync(i.from, i.proposed);
      applied.push('env');
    } else if (i.key === 'profile') {
      setEnvLines(i.file, i.proposed);
      applied.push('profile');
    } else if (i.key === 'autostart') {
      setEnvLines(i.file, { CX_SERVER_AUTOSTART: 'on' });
      applied.push('autostart');
    } else if (i.key === 'loginStart') {
      try {
        enableLoginStart({ data: flags.data });
      } catch (e) {
        fail(`cannot enable the login start: ${e.message}`);
      }
      applied.push('loginStart');
    }
  }
  out({ mode: 'apply', settingsPath: file, backup, applied, skipped: only.filter((k) => !applied.includes(k)) });
}

function cmdLoginStart({ pos, flags }) {
  if (pos[1] !== 'off') fail('usage: cx-setup login-start off --data <dir>');
  if (!flags.data) fail('login-start off needs --data <dir>');
  try {
    out({ mode: 'login-start', ...disableLoginStart({ data: flags.data }) });
  } catch (e) {
    fail(`cannot disable the login start: ${e.message}`);
  }
}

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmds = { plan: cmdPlan, apply: cmdApply, 'login-start': cmdLoginStart };
if (!cmds[pos[0]]) fail('usage: cx-setup plan|apply [--only keys] [--data <dir>]|login-start off --data <dir>');
cmds[pos[0]]({ pos, flags });
