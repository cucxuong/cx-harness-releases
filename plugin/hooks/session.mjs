import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { resolveRoot } from '../lib/root.mjs';
import { autostartOn, serverEnv, upgradeDue } from '../lib/server-start.mjs';
import { readBridgeInfo } from '../bin/cx-super.mjs';
import { mirror } from '../lib/mirror.mjs';
import { pendingMove } from '../lib/projectMove.mjs';
import { folderOf, resolveProject } from '../lib/project.mjs';
import { logHookError, readSession, readStdinJson, rebindOnClear } from '../lib/session.mjs';
import { cliProcess } from '../lib/clipid.mjs';
import { resumePack } from '../bin/cx-state.mjs';

const SOURCES = new Set(['compact', 'clear', 'resume']);
const MAX = 4000;

export function context(input) {
  if (!SOURCES.has(input.source) || !input.session_id) return null;
  if (input.source === 'clear') rebindOnClear(input.session_id, cliProcess({ sessionId: input.session_id, pid: process.ppid }));
  const spec = readSession(input.session_id)?.spec;
  if (!spec || !existsSync(spec)) return null;
  const text = `[cx resume] ${JSON.stringify(resumePack(spec))}`;
  return text.length > MAX ? text.slice(0, MAX - 1) + '~' : text;
}

export function refreshMirror(input) {
  try {
    if (!input.cwd) return;
    const ws = resolveProject({ cwd: input.cwd, sessionId: input.session_id });
    if (!ws) return;
    const project = folderOf(ws.path, input.cwd)?.path;
    if (!project || !existsSync(project)) return;
    const plan = mirror({ wsPath: ws.path, project, dryRun: true });
    if (plan.copied + plan.removed === 0) return;
    const timeout = Number(process.env.CX_MIRROR_TIMEOUT_MS) || 2000;
    const cli = fileURLToPath(new URL('../bin/cx-spec.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [cli, 'mirror', '--project', ws.name, '--folder', project], { windowsHide: true, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error?.code === 'ETIMEDOUT') process.stderr.write(`[cx] spec mirror skipped: over ${timeout} ms\n`);
    else if (r.status !== 0) process.stderr.write(`[cx] spec mirror failed: ${(r.stderr || '').trim()}\n`);
  } catch (err) {
    logHookError('session', err);
  }
}

export function migrateNotice() {
  try {
    if (!pendingMove()) return null;
  } catch {
    return null;
  }
  const cli = fileURLToPath(new URL('../bin/cx-project.mjs', import.meta.url)).split(String.fromCharCode(92)).join('/');
  return '[cx migrate] The CX data root still lists workspaces the old way, so cx scripts find no project. Tell the user, '
    + `show them what \`node "${cli}" migrate --dry-run\` would move into <data root>/projects, and run \`node "${cli}" migrate\` `
    + 'only after they agree (backup first; cx-evolve revert <backup id> undoes it).';
}

export async function startServer({ env = process.env, spawn = nodeSpawn } = {}) {
  try {
    if (!autostartOn(env)) return;
    const home = resolveRoot(env).root;
    const root = fileURLToPath(new URL('..', import.meta.url));
    if (readBridgeInfo(env) && !upgradeDue(home, root)) return;
    mkdirSync(home, { recursive: true });
    const child = spawn(process.execPath, [join(root, 'lib', 'server-start.mjs')], { detached: true, windowsHide: true, stdio: 'ignore', env: serverEnv(env, home), cwd: home });
    child.on?.('error', (err) => logHookError('session', err));
    child.unref();
  } catch (err) {
    logHookError('session', err);
  }
}

async function main() {
  try {
    const input = await readStdinJson();
    refreshMirror(input);
    const ctx = [migrateNotice(), context(input)].filter(Boolean).join('\n') || null;
    if (ctx) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx } }));
    await startServer();
  } catch (err) {
    logHookError('session', err);
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) await main();
