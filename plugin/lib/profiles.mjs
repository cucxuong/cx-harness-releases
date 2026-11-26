import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDirOf, cxHome, samePath } from './paths.mjs';
import { readProject } from './project.mjs';

export const DEFAULT_PROFILE_ID = 'default';
export const AUTH_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : undefined);
const perTopic = (v) => (Number.isInteger(v) && v >= 1 && v <= 6 ? v : undefined);

export function readProfiles(env = process.env) {
  let raw = [];
  try {
    const j = JSON.parse(readFileSync(join(cxHome(), 'app', 'profiles.json'), 'utf8'));
    if (Array.isArray(j?.profiles)) raw = j.profiles;
  } catch { }
  const list = [];
  let nullDefault;
  for (const p of raw) {
    if (typeof p?.id !== 'string' || !p.id) continue;
    if (p.configDir === null && p.id === DEFAULT_PROFILE_ID) { nullDefault = p; continue; }
    if (typeof p.configDir !== 'string' || !p.configDir) continue;
    if (list.some((x) => x.id === p.id || samePath(x.configDir, p.configDir))) continue;
    const mw = posInt(p.maxWorkers);
    const wpt = perTopic(p.workersPerTopic);
    list.push({ id: p.id, name: typeof p.name === 'string' && p.name ? p.name : p.id, configDir: p.configDir, ...(mw ? { maxWorkers: mw } : {}), ...(wpt ? { workersPerTopic: wpt } : {}) });
  }
  if (!list.some((p) => p.id === DEFAULT_PROFILE_ID)) {
    const cur = configDirOf(env);
    const configDir = list.some((p) => samePath(p.configDir, cur)) ? join(cxHome(), 'app', 'default-claude') : cur;
    const mw = posInt(nullDefault?.maxWorkers);
    const wpt = perTopic(nullDefault?.workersPerTopic);
    const name = typeof nullDefault?.name === 'string' && nullDefault.name ? nullDefault.name : DEFAULT_PROFILE_ID;
    list.unshift({ id: DEFAULT_PROFILE_ID, name, configDir, ...(mw ? { maxWorkers: mw } : {}), ...(wpt ? { workersPerTopic: wpt } : {}) });
  }
  return list.sort((a, b) => (a.id === DEFAULT_PROFILE_ID ? -1 : b.id === DEFAULT_PROFILE_ID ? 1 : 0));
}

export function profileOfWorkspace(wsPath, profiles) {
  const id = wsPath ? readProject(wsPath)?.account : undefined;
  return profiles.find((p) => p.id === id) ?? profiles.find((p) => p.id === DEFAULT_PROFILE_ID) ?? profiles[0];
}

export function bandFolder(wsPath, env = process.env) {
  const list = readProfiles(env);
  return list.length > 1 ? profileOfWorkspace(wsPath, list).configDir : undefined;
}

export function profileEnv(env, profile, appEnv = env) {
  const wpt = profile?.workersPerTopic ? { CX_WORKERS_PER_TOPIC: String(profile.workersPerTopic) } : {};
  if (!profile || samePath(profile.configDir, configDirOf(appEnv))) return profile?.workersPerTopic ? { ...env, ...wpt } : env;
  const out = { ...env, ...wpt, CLAUDE_CONFIG_DIR: profile.configDir };
  for (const k of AUTH_ENV) delete out[k];
  return out;
}
