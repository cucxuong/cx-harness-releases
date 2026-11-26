import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { append } from './ledger.mjs';
import { isInside, normPath, samePath } from './paths.mjs';
import { resolveRoot } from './root.mjs';
import { LEDGER_FILE, topicFm } from './topic.mjs';

const KEEP_BACKUPS = 20;
const RETRIES = 3;

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const cleanPath = (v) => String(v ?? '').trim().replace(/^[`'"]|[`'"]$/g, '').replace(/\s+\(.*\)\s*$/, '').trim();
const absPath = (s) => /^([A-Za-z]:[\\/]|[\\/])/.test(s);
const keyOf = (p) => normPath(p).replace(/\\/g, '/');
const homeOf = (env) => (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function claudeJsonPath(env = process.env) {
  if (env.CLAUDE_CONFIG_DIR) return join(env.CLAUDE_CONFIG_DIR, '.claude.json');
  return join(homeOf(env), '.claude.json');
}

export function harnessWorktree(topicDir) {
  if (!topicDir) return null;
  const fm = topicFm(topicDir);
  const wt = cleanPath(fm.worktree);
  if (!absPath(wt)) return null;
  const n = normPath(wt);
  const id = String(fm.id || basename(topicDir));
  return basename(n) === id && basename(dirname(dirname(n))) === '.cx-wt' ? n : null;
}

export function allowedPaths(topicDir, allowed = []) {
  const worktree = harnessWorktree(topicDir) ?? '';
  return [worktree, ...(allowed ?? []).map((a) => String(a ?? '').trim())].filter(absPath).map(normPath);
}

function refusal(path, topicDir, { allowed = [], env = process.env } = {}) {
  const p = String(path ?? '');
  if (!absPath(p) || /[*?]/.test(p)) return `trust refused: ${p} is not an absolute folder path`;
  if (/^[\\/]{2}/.test(p)) return `trust refused: ${p} is a network path`;
  const n = normPath(p);
  if (dirname(n) === n || /^[A-Za-z]:$/.test(n) || samePath(n, homeOf(env)) || samePath(n, homedir())) {
    return `trust refused: ${p} is a filesystem root or the home folder`;
  }
  const list = allowedPaths(topicDir, allowed);
  if (list.some((a) => !samePath(a, n) && isInside(a, n))) return `trust refused: ${keyOf(n)} is a parent of an allowed path`;
  if (!list.some((a) => samePath(a, n))) {
    return `trust refused: ${keyOf(n)} is not the topic worktree or an allowed path${topicDir ? ` of ${basename(topicDir)}` : ''}`;
  }
  if (!isDir(n)) return `trust refused: ${keyOf(n)} is not an existing folder`;
  let real;
  try {
    real = realpathSync(n);
  } catch (e) {
    return `trust refused: ${keyOf(n)} cannot be resolved (${e.message})`;
  }
  if (!samePath(real, n)) return `trust refused: ${keyOf(n)} resolves to ${keyOf(real)} (junction or symlink)`;
  return null;
}

export const trustRefusal = (path, topicDir, opts) => refusal(path, topicDir, opts);

const trustedBy = (projects, n) => Object.entries(projects ?? {})
  .some(([k, v]) => v?.hasTrustDialogAccepted === true && absPath(k) && isInside(n, k));

export function isTrusted(path, { env = process.env, file = claudeJsonPath(env) } = {}) {
  try {
    const p = String(path ?? '');
    if (!absPath(p)) return false;
    const conf = JSON.parse(readFileSync(file, 'utf8'));
    return plainObject(conf) && plainObject(conf.projects) && trustedBy(conf.projects, normPath(p));
  } catch {
    return false;
  }
}

function format(raw) {
  const m = /^\{\r?\n([ \t]+)"/.exec(raw);
  return { indent: m ? m[1] : 0, crlf: raw.includes('\r\n'), eol: /\r?\n$/.exec(raw)?.[0] ?? '' };
}

function serialize(conf, raw) {
  const { indent, crlf, eol } = format(raw);
  const s = JSON.stringify(conf, null, indent);
  return (crlf ? s.replace(/\n/g, '\r\n') : s) + eol;
}

function backup(raw, dir, now) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = join(dir, `claude.json.${now.toISOString().replace(/[-:.]/g, '')}-${randomBytes(3).toString('hex')}.bak`);
  writeFileSync(f, raw, { mode: 0o600 });
  const old = readdirSync(dir).filter((n) => /^claude\.json\..+\.bak$/.test(n)).sort();
  for (const n of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) rmSync(join(dir, n), { force: true });
  return f;
}

export function ensureTrusted(path, topicDir = null, {
  allowed = [], env = process.env, file = claudeJsonPath(env), backupDir, rename = renameSync,
  readText = (f) => readFileSync(f, 'utf8'), now = new Date(),
} = {}) {
  const why = refusal(path, topicDir, { allowed, env });
  if (why) return { ok: false, path: String(path ?? ''), error: why };
  const n = normPath(path);
  const key = keyOf(n);
  const bakDir = backupDir ?? join(resolveRoot(env, process.platform, homeOf(env)).root, 'backups', 'claude-json');
  for (let attempt = 1; ; attempt++) {
    if (!existsSync(file)) return { ok: false, path: key, error: `trust: ${file} not found; run claude once to create it` };
    const raw = readText(file);
    let conf;
    try {
      conf = JSON.parse(raw);
    } catch (e) {
      return { ok: false, path: key, error: `trust: ${file} is not valid JSON (${e.message}); not changed` };
    }
    if (!plainObject(conf)) return { ok: false, path: key, error: `trust: ${file} is not a JSON object; not changed` };
    if (conf.projects !== undefined && !plainObject(conf.projects)) {
      return { ok: false, path: key, error: `trust: ${file} has a projects value that is not an object; not changed` };
    }
    if (trustedBy(conf.projects, n)) return { ok: true, path: key, added: false, file };
    conf.projects ??= {};
    const entry = plainObject(conf.projects[key]) ? conf.projects[key] : {};
    conf.projects[key] = { ...entry, hasTrustDialogAccepted: true };
    const tmp = join(dirname(file), `.${basename(file)}.cx-${process.pid}-${randomBytes(3).toString('hex')}.tmp`);
    let bak = null;
    try {
      writeFileSync(tmp, serialize(conf, raw), { mode: statSync(file).mode & 0o777 });
      if (readText(file) !== raw) {
        rmSync(tmp, { force: true });
        if (attempt < RETRIES) continue;
        return { ok: false, path: key, error: `trust: ${file} kept changing while writing; not changed` };
      }
      bak = backup(raw, bakDir, now);
      rename(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      return { ok: false, path: key, error: `trust: writing ${file} failed (${e.message}); not changed${bak ? `, backup ${bak}` : ''}` };
    }
    if (!topicDir) return { ok: true, path: key, added: true, file, backup: bak };
    try {
      append(join(topicDir, LEDGER_FILE), { type: 'trust.add', path: key });
    } catch (e) {
      return { ok: true, path: key, added: true, file, backup: bak, ledger_error: e.message };
    }
    return { ok: true, path: key, added: true, file, backup: bak };
  }
}
