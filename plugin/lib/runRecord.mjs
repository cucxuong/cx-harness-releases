import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, posix, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { commandKey, readE2eMap, selectSpecs } from './evidence.mjs';

const RECORDS = 'cx-runs.jsonl';
const ENV_TOKEN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const NARROWING = /^(-g|--grep|--grep-invert|--project|--shard|--last-failed|--only-changed|--list)(=|$)/;
const VALUED = new Set([
  '-j', '--workers', '--reporter', '--retries', '--timeout', '--global-timeout', '-c', '--config', '--output',
  '--max-failures', '--repeat-each', '--trace', '--tsconfig', '--browser',
]);

function cutAnd(command) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (q) {
      if (ch === q) q = null;
      else if (q === '"' && ch === '\\' && command[i + 1] === '"') { cur += ch + command[++i]; continue; }
      cur += ch;
    } else if (ch === '"' || ch === "'") { q = ch; cur += ch; }
    else if (ch === '&' && command[i + 1] === '&') { out.push(cur.trim()); cur = ''; i++; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

const tokens = (text) => JSON.parse(commandKey(text));
const specName = (s) => posix.basename(String(s).replace(/\\/g, '/'));
const LOCK = /^\s*node\s+(?:"[^"]*"|'[^']*'|\S+)\s+(?:"[^"]*"|'[^']*'|\S+)\s+--\s+([\s\S]*)$/;

function unlock(text, toks) {
  if (toks.length < 5 || toks[0] !== 'node' || specName(toks[1]) !== 'e2e-lock.mjs' || toks[3] !== '--') return null;
  if (toks.length === 5) return toks[4];
  return LOCK.exec(text)?.[1] ?? toks.slice(4).join(' ');
}

function moveTo(cwd, dir, root) {
  const d = dir.replace(/\\/g, '/');
  let next;
  if (isAbsolute(dir) || /^[A-Za-z]:/.test(d)) {
    if (!root) return null;
    next = relative(resolve(root), resolve(dir)).replace(/\\/g, '/');
    if (next.startsWith('..') || isAbsolute(next)) return null;
  } else next = posix.join(cwd, d);
  return posix.normalize(next || '.');
}

function playwright(toks) {
  let i = 0;
  while (i < toks.length && ENV_TOKEN.test(toks[i])) i++;
  const rest = toks.slice(i);
  const at = rest[0] === 'npx' ? 1 : 0;
  if (rest[at] !== 'playwright' || rest[at + 1] !== 'test') return null;
  const args = rest.slice(at + 2);
  if (args.some((a) => NARROWING.test(a))) return null;
  const specs = [];
  for (let k = 0; k < args.length; k++) {
    if (VALUED.has(args[k])) k++;
    else if (!args[k].startsWith('-')) specs.push(args[k]);
  }
  const names = [...new Set(specs.map(specName))].sort();
  return names.length ? { all: false, names } : { all: true, names: [] };
}

export function runFolder(cwd) {
  const r = gitIn(cwd, ['rev-parse', '--show-toplevel', '--show-prefix']);
  if (r.error || r.status !== 0) return null;
  const [root, prefix = ''] = r.stdout.split(/\r?\n/);
  if (!root) return null;
  return { root, start: posix.normalize(prefix.trim().replace(/\/+$/, '') || '.') };
}

export function splitParts(command, root, start = '.') {
  const parts = [];
  let cwd = start || '.';
  for (const text of cutAnd(String(command ?? ''))) {
    const toks = tokens(text);
    if (toks[0] === 'cd' && toks.length >= 2) {
      const dir = toks[1] === '/d' || toks[1] === '/D' ? toks[2] : toks[1];
      const next = dir === undefined ? null : moveTo(cwd, dir, root);
      if (next !== null && toks.length <= (toks[1] === dir ? 2 : 3)) { cwd = next; continue; }
    }
    if (toks[0] === 'set' && toks.length === 2 && ENV_TOKEN.test(toks[1])) continue;
    const inner = unlock(text, toks);
    if (inner !== null) { parts.push(...splitParts(inner, root, cwd)); continue; }
    parts.push({ cwd, key: commandKey(text), text, e2e: playwright(toks) });
  }
  return parts;
}

export function e2eOfParts(parts) {
  const pw = parts.filter((p) => p.e2e);
  if (!pw.length) return null;
  if (pw.some((p) => p.e2e.all)) return { all: true, names: [] };
  return { all: false, names: [...new Set(pw.flatMap((p) => p.e2e.names))].sort() };
}

const gitIn = (cwd, args, env) => spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });

export function recordFile(repo) {
  const r = gitIn(repo, ['rev-parse', '--git-common-dir']);
  if (r.error || r.status !== 0 || !r.stdout.trim()) return null;
  return join(resolve(repo, r.stdout.trim()), RECORDS);
}

export function treeOf(cwd) {
  if (!existsSync(cwd)) return null;
  const p = gitIn(cwd, ['rev-parse', '--git-path', 'index']);
  if (p.error || p.status !== 0) return null;
  const index = resolve(cwd, p.stdout.trim());
  const tmp = mkdtempSync(join(tmpdir(), 'cx-tree-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, 'index') };
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    if (gitIn(cwd, ['add', '-A'], env).status !== 0) return null;
    const tree = gitIn(cwd, ['write-tree'], env);
    return tree.status === 0 ? tree.stdout.trim() || null : null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function appendGreen(repo, { commit, tree, source, parts, e2e, golden, crashRerun }) {
  const file = recordFile(repo);
  if (!file || !tree) return null;
  const rec = {
    ts: new Date().toISOString(),
    commit: commit ?? null,
    tree,
    source: source ?? null,
    parts: (parts ?? []).map(({ cwd, key, text, e2e: pe }) => ({ cwd, key, text, e2e: pe ?? null })),
    e2e: e2e ?? null,
    golden: golden === true,
    ...(crashRerun?.length && { crashRerun }),
  };
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
  return rec;
}

export function readRecords(repo) {
  const file = recordFile(repo);
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').flatMap((l) => {
    try {
      const r = JSON.parse(l);
      return r && typeof r === 'object' && typeof r.tree === 'string' ? [r] : [];
    } catch {
      return [];
    }
  });
}

function asRequest(request) {
  if (typeof request === 'string') {
    const parts = splitParts(request);
    return { parts, e2e: e2eOfParts(parts), golden: false };
  }
  return { parts: request?.parts ?? [], e2e: request?.e2e ?? null, golden: request?.golden === true };
}

function holds(rec, req) {
  const plain = req.parts.filter((p) => !p.e2e);
  const have = rec.parts ?? [];
  if (!plain.every((p) => have.some((h) => h.cwd === p.cwd && h.key === p.key))) return false;
  if (req.e2e) {
    if (!rec.e2e) return false;
    if (!rec.e2e.all && (req.e2e.all || !req.e2e.names.every((n) => rec.e2e.names.includes(n)))) return false;
  }
  return !req.golden || rec.golden === true;
}

export function covered(repo, tree, request) {
  if (!tree) return null;
  const req = asRequest(request);
  return readRecords(repo).filter((r) => r.tree === tree && holds(r, req)).at(-1) ?? null;
}

export function coversRun(green, red) {
  const parts = splitParts(green);
  return holds({ parts, e2e: e2eOfParts(parts), golden: false }, asRequest(red));
}

export function coveredLater(runs, run, ok = () => true) {
  return runs.slice(runs.lastIndexOf(run) + 1).some((g) => g.exit === 0 && coversRun(String(g.command ?? ''), String(run.command ?? '')) && ok(g));
}

const SHARED = new Set(['app/e2e/e2e-map.json', 'app/playwright.config.ts', 'app/vite.config.ts', 'package.json', 'package-lock.json', 'app/test/setup-lock.ts']);
const SHARED_DIR = /^app\/(e2e|test)\/helpers\//;
const FREE = /^(docs|tests|plugin\/(skills|agents|evals|templates))\//;
const E2E_MAP = 'app/e2e/e2e-map.json';

function baseBranch(repo) {
  const own = gitIn(repo, ['config', '--get', 'cx.baseBranch']);
  if (own.status === 0 && own.stdout.trim()) return own.stdout.trim();
  const def = gitIn(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (def.status === 0 && def.stdout.trim()) return def.stdout.trim().replace(/^origin\//, '');
  return ['dev', 'main', 'master'].find((b) => gitIn(repo, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`]).status === 0) ?? null;
}

function changedNames(repo, from, to) {
  const r = gitIn(repo, ['diff', '--name-only', '--no-renames', '-z', from, to]);
  return r.error || r.status !== 0 ? null : r.stdout.split('\0').filter(Boolean);
}

function selects(map, file, e2e) {
  if (!map) return true;
  const s = selectSpecs(map, [file]);
  return s.all_e2e || (s.specs.length > 0 && (e2e.all || s.specs.some((x) => e2e.names.includes(specName(x)))));
}

export function devMoveCovered(repo, tree, request, { base } = {}) {
  const req = asRequest(request);
  if (!tree || !req.e2e) return null;
  const want = { parts: [], e2e: req.e2e, golden: req.golden };
  const recs = readRecords(repo).filter((r) => r.tree !== tree && r.e2e && holds(r, want));
  const root = recs.length ? runFolder(repo)?.root : null;
  const b = root ? base ?? baseBranch(root) : null;
  const mb = b ? gitIn(root, ['merge-base', `origin/${b}`, 'HEAD']) : null;
  if (!mb || mb.error || mb.status !== 0) return null;
  const mine = changedNames(root, mb.stdout.trim(), tree);
  if (!mine) return null;
  const own = new Set(mine);
  let map = null;
  try { map = readE2eMap(root, E2E_MAP); } catch { map = null; }
  const related = (f) => own.has(f) || SHARED.has(f) || SHARED_DIR.test(f)
    || (f.startsWith('app/') ? selects(map, f, req.e2e) : !FREE.test(f) && !f.endsWith('.md'));
  for (const record of recs.reverse()) {
    const files = changedNames(root, record.tree, tree);
    if (files && !files.some(related)) return { record, files };
  }
  return null;
}

function headTree(repo) {
  const tree = treeOf(repo);
  const head = gitIn(repo, ['rev-parse', 'HEAD^{tree}']);
  return { tree, clean: Boolean(tree) && head.status === 0 && head.stdout.trim() === tree };
}

export function gateCover({ repo, merged } = {}) {
  let at = null;
  const notes = new Set();
  const by = (run) => {
    if (merged || !repo) return null;
    at ??= headTree(repo);
    const cmd = String(run.command ?? '');
    const exact = at.clean ? covered(repo, at.tree, cmd) : null;
    if (exact) {
      notes.add(`green ${exact.source} run of the head tree at ${exact.ts}`);
      return exact;
    }
    if (run.exit !== 0) return null;
    const plain = splitParts(cmd).filter((p) => !p.e2e);
    if (plain.length && !(at.clean && covered(repo, at.tree, { parts: plain, e2e: null }))) return null;
    const move = devMoveCovered(repo, at.tree, cmd);
    if (!move) return null;
    notes.add(`e2e reused across a dev move from ${String(move.record.commit ?? '').slice(0, 7)} (${move.files.length} files from the base)`);
    return move.record;
  };
  by.note = () => (notes.size ? [...notes].join('; ') : undefined);
  return by;
}
