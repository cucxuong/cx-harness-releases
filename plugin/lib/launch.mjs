import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { coordinatorFor } from './kind.mjs';
import { BYPASS_CONSENT_RE, loadEnv } from './env.mjs';
import { normPath, samePath } from './paths.mjs';
import { classify, readSessions } from './queue.mjs';
import { TOPIC_FILE, isTopicDir, topicFm, topicText, topicsRoot } from './topic.mjs';
import { LIMIT_LINE } from './usageLimit.mjs';

export const DEFAULT_MODE = 'acceptEdits';
const SESSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
export const DEFAULT_MAX_WAIT_MS = String(6 * 60 * 60 * 1000);
export const DEFAULT_RECHECK_MS = String(10 * 60 * 1000);
const positiveInt = (v, d) => (/^\d+$/.test(String(v).trim()) && Number(v) > 0 ? String(v).trim() : d);
const SAFE_ARG = /^[\w.:/\[\] -]+$/;

const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

function workspaceOf(specDir) {
  const parent = dirname(specDir);
  if (!samePath(parent, topicsRoot(dirname(parent)))) throw new Error(`spec dir is not under <workspace>/topics: ${specDir}`);
  const path = normPath(dirname(parent));
  return { name: basename(path), path };
}

const cleanPath = (v) => String(v || '').trim().replace(/^[`'"]|[`'"]$/g, '').replace(/\s+\(.*\)\s*$/, '').trim();
const absPath = (s) => /^([A-Za-z]:[\\/]|[\\/])/.test(s);

export function conventionsRepo(planText) {
  const m = /^## Conventions[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(planText);
  if (!m) return null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!/code|repo/i.test(line)) continue;
    for (const [, p] of line.matchAll(/`([^`]+)`/g)) if (absPath(p)) return p;
    const rest = line.replace(/`[^`]*`/g, ' ');
    for (const [p] of rest.matchAll(/[^\s,`]+/g)) {
      const t = p.replace(/[.;:)]+$/, '');
      if (absPath(t)) return t;
    }
  }
  return null;
}

export function resolveRepo(specDir) {
  const planText = topicText(specDir);
  const fm = topicFm(specDir);
  const wt = cleanPath(fm.worktree);
  if (wt) {
    if (!isDir(wt)) throw new Error(`spec worktree does not exist: ${wt}`);
    return { repo: normPath(wt), via: 'worktree' };
  }
  const key = ['repo', 'code_repo', 'code-repo'].find((k) => cleanPath(fm[k]));
  const cand = key ? { repo: cleanPath(fm[key]), via: `frontmatter.${key}` } : { repo: conventionsRepo(planText), via: 'conventions' };
  if (!cand.repo) throw new Error(`no code repo for spec ${basename(specDir)}: set worktree/repo in the ${TOPIC_FILE} frontmatter or a code path under ## Conventions`);
  if (!isDir(cand.repo)) throw new Error(`code repo does not exist: ${cand.repo} (from ${cand.via})`);
  return { repo: normPath(cand.repo), via: cand.via };
}

export function launchMode(wsPath, env = process.env) {
  const conf = loadEnv({ workspace: wsPath }).values;
  const requested = (env.CX_PERMISSION_MODE ?? conf.CX_PERMISSION_MODE ?? DEFAULT_MODE) || DEFAULT_MODE;
  const consent = String(env.CX_BYPASS_CONSENT ?? conf.CX_BYPASS_CONSENT ?? '').trim();
  const reason = !SESSION_MODES.includes(requested) ? 'unknown-value' : requested === 'bypassPermissions' && !BYPASS_CONSENT_RE.test(consent) ? 'no-consent' : null;
  return { mode: reason ? DEFAULT_MODE : requested, requested, reason };
}

export function launchSpec({ specDir, env = process.env, now = Date.now() } = {}) {
  const dir = normPath(specDir);
  if (!isTopicDir(dir)) return { ok: false, error: `not a spec dir: ${dir}` };
  const id = basename(dir);
  let ws, repo;
  try {
    ws = workspaceOf(dir);
    repo = resolveRepo(dir);
  } catch (e) {
    return { ok: false, spec: id, error: e.message };
  }
  const conf = loadEnv({ workspace: ws.path }).values;
  const cfg = (k, d) => env[k] ?? conf[k] ?? d;
  const coord = coordinatorFor({ unattended: true, env: { CX_COORD_MODEL: env.CX_COORD_MODEL ?? env.CX_COORDINATOR_MODEL ?? conf.CX_COORDINATOR_MODEL ?? conf.CX_COORD_MODEL } });
  const model = coord.model;
  const { mode, requested, reason: modeReason } = launchMode(ws.path, env);
  for (const [k, v] of [['spec id', id], ['CX_COORD_MODEL', model], ['CX_PERMISSION_MODE', requested]]) {
    if (!SAFE_ARG.test(v)) return { ok: false, spec: id, error: `unsafe ${k}: ${JSON.stringify(v)}` };
  }
  const prompt = `/cx:resume ${id}`;
  const cmd = ['claude', '--bg', prompt, '--model', model, '--permission-mode', mode];
  const added = {
    CLAUDE_CODE_RETRY_WATCHDOG: '1',
    CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS: cfg('CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS', DEFAULT_MAX_WAIT_MS),
    CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS: cfg('CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS', DEFAULT_RECHECK_MS),
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: positiveInt(cfg('CX_PRINT_BG_CEILING_MS', ''), DEFAULT_MAX_WAIT_MS),
    CX_AUTOPILOT: cfg('CX_AUTOPILOT', 'on') === 'off' ? 'off' : 'on',
    CX_HEADLESS: '1',
    ...(env.CX_WORKERS_PER_TOPIC ? { CX_WORKERS_PER_TOPIC: String(env.CX_WORKERS_PER_TOPIC) } : {}),
  };
  const base = {
    spec: id, workspace: ws.name, name: `${ws.name} › ${id}`, prompt, model, mode, cwd: repo.repo, repo_via: repo.via,
    coordinator: coord.kind, effort: coord.effort, cmd, ...(modeReason ? { mode_reason: modeReason } : {}),
  };

  const owner = classify(dir, ws.name, readSessions(), now).owner;
  if (owner) return { ok: false, ...base, owner, error: `spec ${id} already has a live owner session ${owner}` };
  return { ok: true, ...base, env: added };
}

const RUN_LOG_TAIL = 8192;

export function runLogEnd(log) {
  let text, at;
  try {
    const st = statSync(log);
    const size = st.size;
    at = st.mtimeMs;
    const buf = Buffer.alloc(Math.min(size, RUN_LOG_TAIL));
    const fd = openSync(log, 'r');
    try { readSync(fd, buf, 0, buf.length, size - buf.length); } finally { closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return null; }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.findLast((l) => LIMIT_LINE.test(l));
  if (hit) return { cause: 'limit', message: hit.slice(hit.search(LIMIT_LINE)).slice(0, 200), at };
  const last = lines.at(-1) ?? '';
  return { cause: /\berror\b/i.test(last) ? 'crash' : 'done', message: last.slice(0, 200), at };
}
