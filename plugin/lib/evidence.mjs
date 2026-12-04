import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const KEYS = {
  'test-affected': ['testAffected', '{files}'],
  'test-full': ['testFull', null],
  e2e: ['e2e', '{specs}'],
  'e2e-map': ['e2eMap', null],
};
const LINE = /^\s*[-*]\s+([a-z0-9][a-z0-9-]*)\s*:(.*)$/;

function dist(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const nearMiss = (key) => Object.keys(KEYS).find((k) => k.length > 3 && dist(key, k) <= 2);

function conventions(planText) {
  const lines = String(planText).split(/\r?\n/);
  const i = lines.findIndex((l) => /^##\s+Conventions\b/.test(l));
  if (i < 0) return { lines: [], start: 0 };
  let j = i + 1;
  while (j < lines.length && !/^##\s/.test(lines[j])) j++;
  return { lines: lines.slice(i + 1, j), start: i + 2 };
}

const unwrap = (v) => v.trim().replace(/^`+([^`]*)`+$/, '$1').trim();

export function evidenceConf(planText) {
  const { lines, start } = conventions(planText);
  const conf = { testAffected: null, testFull: null, e2e: null, e2eMap: null };
  const errors = [];
  const seen = new Set();
  let found = false;
  let fenced = false;
  lines.forEach((l, k) => {
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; return; }
    if (fenced) return;
    const m = LINE.exec(l);
    if (!m) return;
    const key = m[1];
    const line = start + k;
    const def = KEYS[key];
    if (!def) {
      const near = nearMiss(key);
      if (near) errors.push({ line, msg: `unknown evidence key ${key} (did you mean ${near}?)` });
      return;
    }
    found = true;
    if (seen.has(key)) errors.push({ line, msg: `duplicate evidence key ${key}` });
    seen.add(key);
    const val = unwrap(m[2]);
    if (!val) errors.push({ line, msg: `${key} has an empty value` });
    else if (def[1] && !val.includes(def[1])) errors.push({ line, msg: `${key} must contain ${def[1]}` });
    if (val && conf[def[0]] === null) conf[def[0]] = val;
  });
  return { conf: found ? conf : null, errors };
}

export function trackedE2eMaps(repo) {
  const r = spawnSync('git', ['ls-files', '-z', '--', '*e2e-map.json', 'e2e-map.json'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split('\0').filter(Boolean);
}

export function commandKey(s) {
  const toks = [];
  let t = null;
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      else if (q === '"' && ch === '\\' && s[i + 1] === '"') t += s[++i];
      else t += ch;
    } else if (ch === '"' || ch === "'") { q = ch; t ??= ''; }
    else if (/\s/.test(ch)) { if (t !== null) toks.push(t); t = null; }
    else t = (t ?? '') + ch;
  }
  if (t !== null) toks.push(t);
  return JSON.stringify(toks);
}

export function contentKey(cwd, command) {
  const git = (args, env) => spawnSync('git', args, { windowsHide: true, cwd, env, encoding: 'utf8' });
  const p = git(['rev-parse', '--git-path', 'index']);
  if (p.status !== 0) return null;
  const index = resolve(cwd, p.stdout.trim());
  const tmp = mkdtempSync(join(tmpdir(), 'cx-key-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, 'index') };
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    if (git(['add', '-A'], env).status !== 0) return null;
    const tree = git(['write-tree'], env);
    if (tree.status !== 0) return null;
    return createHash('sha256').update(`${command}\0${tree.stdout.trim()}`).digest('hex');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}


export function shellQuote(arg) {
  if (process.platform === 'win32') {
    if (/^[\w@+=:,./\\-]+$/.test(arg)) return arg;
    return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  }
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function repoRel(root, f) {
  const r = relative(root, resolve(root, f));
  if (!r || isAbsolute(r) || r === '..' || r.startsWith(`..${sep}`)) return null;
  return process.platform === 'win32' ? r.replace(/\\/g, '/') : r;
}

const UNQUOTABLE = process.platform === 'win32' ? /["%\r\n]/ : /[\r\n]/;

export function fill(template, key, paths) {
  const bad = paths.find((p) => UNQUOTABLE.test(p));
  if (bad !== undefined) throw new Error(`cannot quote ${JSON.stringify(bad)} for the ${process.platform === 'win32' ? 'cmd' : 'sh'} shell`);
  return template.split(`{${key}}`).join(paths.map(shellQuote).join(' ')).trim();
}

const TEST_EXTS = { '.ts': ['.ts', '.tsx'], '.tsx': ['.tsx', '.ts'], '.js': ['.js', '.jsx'], '.jsx': ['.jsx', '.js'] };

function testsFor(root, file) {
  const ext = extname(file);
  const base = posix.basename(file, ext);
  if (!ext || /\.(test|spec)$/.test(base)) return [];
  const dirs = [posix.dirname(file)];
  for (let d = dirs[0]; ; d = posix.dirname(d)) {
    dirs.push(d === '.' ? 'test' : `${d}/test`);
    if (d === '.') break;
  }
  return dirs.flatMap((d) => (TEST_EXTS[ext] ?? [ext]).map((e) => posix.join(d, `${base}.test${e}`))).filter((f) => existsSync(join(root, f)));
}

export function affectedFiles(root, files) {
  const out = new Set();
  for (const f of files) {
    if (!existsSync(join(root, f))) continue;
    out.add(f);
    for (const t of testsFor(root, f)) out.add(t);
  }
  return [...out];
}

const isGlob = (s) => /[*?[\]{}]/.test(s);

export function readE2eMap(root, mapPath) {
  const file = resolve(root, mapPath);
  if (!existsSync(file)) throw new Error(`e2e-map not found: ${mapPath}`);
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`e2e-map ${mapPath}: ${e.message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`e2e-map ${mapPath}: not a { glob: [specs] } object`);
  const base = dirname(file);
  const entries = Object.entries(raw).map(([glob, specs]) => {
    if (!Array.isArray(specs)) throw new Error(`e2e-map ${mapPath}: ${glob} must map to an array`);
    return {
      glob,
      specs: specs.map((s) => {
        const r = repoRel(root, resolve(base, s));
        if (r === null) throw new Error(`e2e-map ${mapPath}: ${s} is outside the repo`);
        return r;
      }),
    };
  });
  const lits = entries.map(({ glob }) => {
    const segs = glob.split('/');
    const i = segs.findIndex(isGlob);
    return segs.slice(0, i < 0 ? -1 : i);
  });
  const common = lits.reduce((p, l) => {
    let i = 0;
    while (i < p.length && p[i] === l[i]) i++;
    return p.slice(0, i);
  }, lits[0] ?? []);
  return { entries, specs: [...new Set(entries.flatMap((e) => e.specs))], root: common.join('/') };
}

const matches = (f, glob) => posix.matchesGlob(f, glob);
const underRoot = (map, f) => !map.root || f === map.root || f.startsWith(`${map.root}/`);

export function selectSpecs(map, files) {
  const specs = new Set();
  let all = false;
  for (const f of files) {
    const hits = map.entries.filter((e) => matches(f, e.glob));
    for (const e of hits) e.specs.forEach((s) => specs.add(s));
    if (map.specs.includes(f)) specs.add(f);
    else if (!hits.length && underRoot(map, f)) all = true;
  }
  return { specs: [...specs].sort(), all_e2e: all };
}

export function reopenTasks(map, taskFiles, fails) {
  const hit = (s) => fails.some((f) => s === f || s.endsWith(`/${f}`));
  const globs = map.entries.filter((e) => e.specs.some(hit)).map((e) => e.glob);
  const ids = [...taskFiles].filter(([, files]) => files.some((f) => hit(f) || globs.some((g) => matches(f, g)))).map(([id]) => id);
  return ids.length ? ids : [...taskFiles.keys()];
}

export function cachedRun(ledgerFile, key, command) {
  if (!key || !existsSync(ledgerFile)) return null;
  let hit = null;
  for (const l of readFileSync(ledgerFile, 'utf8').split('\n')) {
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (e?.type === 'evidence.run' && e.key === key && e.command === command && e.exit === 0) hit = e;
  }
  return hit;
}
