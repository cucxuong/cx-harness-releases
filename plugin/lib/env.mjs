import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cxHome } from './paths.mjs';
import { resolveProject } from './project.mjs';

export const DEFAULTS = {
  CX_EGRESS: 'strict',
  CX_JEV: 'off',
  CX_NOTIFY: 'desktop',
  CX_USER_LANG: 'vi',
  CX_MAX_WORKERS: '1',
  CX_WORKERS_PER_TOPIC: '2',
  CX_CTX_SOFT: '100000',
  CX_CTX_HARD: '150000',
  CX_CACHE_TTL_MIN: '60',
  CX_CTX_IDLE: '40000',
  CX_FORK_MAX_CTX: '60000',
  CX_FORK_MAX_BUDGET: '40000',
  CX_COORD_MODEL: 'sonnet',
  CX_RESERVE: '0',
  CX_AUTOPILOT: 'on',
  CX_ASK_TIMEOUT: '5m',
  CX_LEARN: 'weekly',
};

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.endsWith(v[0])) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

function readEnvFile(file) {
  try {
    return parseEnv(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export const BYPASS_CONSENT_RE = /^\d{4}-\d{2}-\d{2}/;

export function loadEnv({ cwd, sessionId, workspace, home, env = process.env } = {}) {
  let wsPath = workspace;
  if (!wsPath) wsPath = resolveProject({ cwd, sessionId })?.path;
  const layers = [
    ['default', DEFAULTS],
    ['global', readEnvFile(join(home ?? cxHome(), 'env'))],
    ['workspace', wsPath ? readEnvFile(join(wsPath, '.env')) : {}],
  ];
  const values = {};
  const sources = {};
  for (const [src, vars] of layers) {
    for (const [k, v] of Object.entries(vars)) {
      values[k] = v;
      sources[k] = src;
    }
  }
  const keys = new Set([...Object.keys(values), 'TYPESAFE_API_KEY', 'JEV_TYPESAFE_AI']);
  for (const k of Object.keys(env)) if (k.startsWith('CX_')) keys.add(k);
  for (const k of keys) {
    if (env[k] !== undefined) {
      values[k] = env[k];
      sources[k] = 'process';
    }
  }
  return { values, sources };
}
