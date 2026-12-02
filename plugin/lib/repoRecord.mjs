import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join, relative } from 'node:path';
import { parseRequirements } from './specdoc.mjs';
import { statusKind } from './progress.mjs';
import { readTickets, requirementTexts, sectionLines, topicFm, topicText } from './topic.mjs';

export const AREAS_DIR = 'docs/areas';
export const AREA_INDEX = `${AREAS_DIR}/README.md`;
const AREA_MAX_BYTES = 20480;
export const RECORD_FILE = 'record.md';
const AREA_ID = /^([A-Z]{2,8})-([DR])(\d+)$/;
const PREFIX = /^[A-Z]{2,8}$/;
const ENTRY = /^- ([A-Za-z][A-Za-z0-9]*-[A-Za-z]\d+)(?=\s|$)(.*)$/;
const SECTION_KIND = { decisions: 'D', requirements: 'R' };
const CITED_PATH = /^(plugin|app|tests|docs)\/[^\s<>*?{}[\]]*$/;
const TEST_FILE = /(^|\/)(tests?|e2e|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const present = (repo, p) => existsSync(join(repo, p)) || spawnSync('git', ['check-ignore', '-q', '--', p], { cwd: repo, windowsHide: true }).status === 0;
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const listOf = (v) => String(v ?? '').trim().replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["'`]|["'`]$/g, '')).filter(Boolean);

function sourcesOf(rest) {
  const groups = [...rest.matchAll(/\(from ([^()]*)\)/g)];
  if (!groups.length) return [];
  return groups.at(-1)[1].split(';').map((part) => part.trim().split(/[\s,]+/).filter(Boolean))
    .filter((toks) => toks.length).map(([topic, ...ids]) => ({ topic, ids }));
}

function parseArea(file, text) {
  const lines = text.split(/\r?\n/);
  const fm = {};
  const fmLine = {};
  let body = 0;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === '---') { body = i + 1; break; }
      const kv = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
      if (kv) { fm[kv[1]] = kv[2].trim(); fmLine[kv[1]] = i + 1; }
    }
  }
  const entries = [];
  let section = null;
  for (let i = body; i < lines.length; i++) {
    const h = /^##\s+(.+?)\s*$/.exec(lines[i]);
    if (h) { section = h[1].toLowerCase(); continue; }
    if (!(section in SECTION_KIND)) continue;
    const m = ENTRY.exec(lines[i]);
    if (!m) continue;
    const rest = m[2].trim();
    const moved = /^moved to (\S+)/.exec(rest);
    const state = moved ? 'moved' : /^removed\b/.test(rest) ? 'removed' : 'in force';
    entries.push({
      id: m[1], kind: AREA_ID.exec(m[1])?.[2] ?? null, state, text: rest, sources: sourcesOf(rest), line: i + 1,
      section: SECTION_KIND[section], raw: lines[i], ...(moved ? { to: moved[1] } : {}),
    });
  }
  return { file, area: fm.area ?? '', prefix: fm.prefix ?? '', paths: listOf(fm.paths), lines: fmLine, bytes: Buffer.byteLength(text), text, entries };
}

function areaFiles(repo) {
  const root = join(repo, AREAS_DIR);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((n) => n.endsWith('.md') && n !== 'README.md' && statSync(join(root, n)).isFile()).sort();
}

function loadAreas(repo) {
  return areaFiles(repo).map((n) => parseArea(`${AREAS_DIR}/${n}`, read(join(repo, AREAS_DIR, n))));
}

export function readAreas(repo) {
  return loadAreas(repo).map(({ file, area, prefix, paths, entries }) => ({
    file, area, prefix, paths, entries: entries.map(({ id, kind, state, text, sources, line }) => ({ id, kind, state, text, sources, line })),
  }));
}

const indexNames = (index, name) => new RegExp(`(^|[^\\w.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'm').test(index);

export function checkAreas(repo) {
  const areas = loadAreas(repo);
  const index = read(join(repo, AREA_INDEX));
  const problems = [];
  const at = (a, line, msg) => problems.push(`${a.file}:${line}: ${msg}`);
  const owner = new Map();
  const ids = new Map();
  for (const a of areas) for (const e of a.entries) if (!ids.has(e.id)) ids.set(e.id, `${a.file}:${e.line}`);
  for (const a of areas) {
    const pl = a.lines.prefix ?? 1;
    if (!PREFIX.test(a.prefix)) at(a, pl, `prefix "${a.prefix}" is not 2 to 8 capital letters`);
    else if (owner.has(a.prefix)) at(a, pl, `prefix ${a.prefix} is also used by ${owner.get(a.prefix)}`);
    else owner.set(a.prefix, a.file);
    for (const p of a.paths) if (!present(repo, p)) at(a, a.lines.paths ?? 1, `paths entry ${p} does not exist`);
    for (const e of a.entries) {
      const m = AREA_ID.exec(e.id);
      if (!m) at(a, e.line, `${e.id} is not an id <PREFIX>-D<n> or <PREFIX>-R<n>`);
      else if (m[1] !== a.prefix) at(a, e.line, `${e.id} does not have the prefix ${a.prefix} of this file`);
      else if (m[2] !== e.section) at(a, e.line, `${e.id} is a ${m[2] === 'D' ? 'decision' : 'requirement'} under ## ${e.section === 'D' ? 'Decisions' : 'Requirements'}`);
      const first = ids.get(e.id);
      if (first !== `${a.file}:${e.line}`) at(a, e.line, `duplicate id ${e.id} (first at ${first})`);
      if (e.state === 'moved' && !ids.has(e.to)) at(a, e.line, `${e.id} moved to ${e.to}, which has no entry`);
    }
    a.text.split(/\r?\n/).forEach((l, i) => {
      for (const m of l.matchAll(/`([^`\n]+)`/g)) {
        const p = m[1].trim();
        if (CITED_PATH.test(p) && !present(repo, p)) at(a, i + 1, `path ${p} does not exist`);
      }
    });
    if (a.bytes > AREA_MAX_BYTES) at(a, 1, `${a.bytes} bytes, over ${AREA_MAX_BYTES}`);
    const name = a.file.slice(AREAS_DIR.length + 1);
    if (!indexNames(index, name)) at(a, 1, `${AREA_INDEX} does not name ${name}`);
  }
  return problems;
}

export function danglingCitations(repo, files) {
  const areas = loadAreas(repo);
  const prefixes = new Set(areas.map((a) => a.prefix).filter((p) => PREFIX.test(p)));
  const ids = new Set(areas.flatMap((a) => a.entries.map((e) => e.id)));
  const found = [];
  if (!prefixes.size) return found;
  for (const f of files) {
    const abs = isAbsolute(f) ? f : join(repo, f);
    const rel = relative(repo, abs).replace(/\\/g, '/');
    read(abs).split(/\r?\n/).forEach((l, i) => {
      for (const m of l.matchAll(/(?<![A-Za-z0-9_-])([A-Z]{2,8})-([DR])(\d+)(?![\w])/g)) {
        if (prefixes.has(m[1]) && !ids.has(m[0])) found.push({ id: m[0], file: rel, line: i + 1 });
      }
    });
  }
  return found;
}

export function topicIds(dir) {
  const ids = [];
  const replaces = [];
  for (const l of sectionLines(topicText(dir), 'Decisions')) {
    const m = /^- (D\d+)(?=\s|$)/.exec(l);
    if (!m) continue;
    if (!ids.includes(m[1])) ids.push(m[1]);
    const r = /^- D\d+\s+(?:\([^)]*\)\s+)?replaces\s+([A-Z]{2,8}-[DR]\d+)\b/.exec(l);
    if (r) replaces.push({ id: m[1], target: r[1] });
  }
  for (const t of readTickets(dir)) {
    if (statusKind(t.status) === 'abandoned') continue;
    const text = sectionLines(t.text, 'Requirements').join('\n');
    const lines = text.split(/\r?\n/);
    const all = parseRequirements(text);
    const removed = new Set(all.filter((r) => /^- R\d+\.\d+ removed:/.test(lines[r.line - 1])).map((r) => r.id));
    for (const r of all) if (!removed.has(r.id) && !ids.includes(r.id)) ids.push(r.id);
  }
  return { ids, replaces };
}

function baseBranch(repo) {
  const own = git(repo, ['config', '--get', 'cx.baseBranch']);
  if (own.status === 0 && own.stdout.trim()) return own.stdout.trim();
  const r = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().replace(/^origin\//, '');
  for (const b of ['main', 'master']) if (git(repo, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`]).status === 0) return b;
  return 'main';
}

function baseRef(work) {
  const base = baseBranch(work);
  return [`origin/${base}`, base].find((ref) => git(work, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).status === 0) ?? null;
}

function changedFiles(work) {
  const ref = baseRef(work);
  if (!ref) return null;
  const r = git(work, ['diff', '--name-only', `${ref}...HEAD`]);
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((f) => f.trim()).filter(Boolean) : null;
}

const covers = (p, f) => f === p || f.startsWith(p.endsWith('/') ? p : `${p}/`);

export function readRecordFile(dir) {
  const named = new Set();
  const skipped = new Map();
  for (const l of read(join(dir, 'evidence', RECORD_FILE)).split(/\r?\n/)) {
    const m = /^- (D\d+|R\d+\.\d+) (->\s*\S.*|skipped:\s*(.*))$/.exec(l.trim());
    if (!m) continue;
    if (m[2].startsWith('->')) named.add(m[1]);
    else if (m[3].trim()) { named.add(m[1]); skipped.set(m[1], m[3].trim()); }
  }
  return { named, skipped };
}

function replaceProblems(work, areas, replaces) {
  const ref = replaces.length ? baseRef(work) : null;
  const out = [];
  for (const { id, target } of replaces) {
    const where = areas.flatMap((a) => a.entries.filter((e) => e.id === target).map((e) => ({ a, e })))[0];
    if (!where) { out.push(`${id} replaces ${target}, and the work dir has no entry ${target}`); continue; }
    const old = ref ? git(work, ['show', `${ref}:${where.a.file}`]) : null;
    const before = old?.status === 0 ? old.stdout.split(/\r?\n/).find((l) => ENTRY.exec(l)?.[1] === target) : null;
    if (before != null && before.trim() === where.e.raw.trim()) out.push(`${id} replaces ${target}, and its line is the same as in ${ref}`);
  }
  return out;
}

export function recordState(dir, work, topicId, skipped = new Map()) {
  const { ids, replaces } = topicIds(dir);
  const areas = loadAreas(work);
  const carried = new Map();
  for (const a of areas) for (const e of a.entries) for (const s of e.sources) {
    if (s.topic !== topicId) continue;
    for (const id of s.ids) if (ids.includes(id)) carried.set(id, [...(carried.get(id) ?? []), e.id]);
  }
  const missing = ids.filter((id) => !carried.has(id) && !skipped.has(id));
  return { ids, areas, carried, missing, problems: checkAreas(work), replaced: replaceProblems(work, areas, replaces) };
}

export const RECORD_LEVELS = new Set(['L2', 'L3']);
export const recordLevel = (dir) => RECORD_LEVELS.has(String(topicFm(dir).level ?? '').trim());
export const NOT_RECORD_LEVEL = 'level below L2: the decisions stay in the topic, no docs/areas entries';
export const recordSkip = (dir, branch) => (!branch ? 'the topic changes no repository' : recordLevel(dir) ? null : NOT_RECORD_LEVEL);

const bestArea = (areas, files) => {
  let best = null;
  let hits = 0;
  for (const a of areas) {
    const n = files.filter((f) => a.paths.some((p) => covers(p, f))).length;
    if (n > hits) { best = a; hits = n; }
  }
  return best;
};

const filesOfTicket = (t) => (/^- files: (.*)$/m.exec(t.result ?? '')?.[1] ?? '').split(/[\s,]+/).map((f) => f.replace(/\\/g, '/')).filter(Boolean);

export function draftEntries(dir, topicId, areas, missing, changed) {
  const replacing = new Set(topicIds(dir).replaces.map((r) => r.id));
  const decisions = new Map();
  for (const l of sectionLines(topicText(dir), 'Decisions')) {
    const m = /^- (D\d+)\s+(?:\([^)]*\)\s+)?(.*)$/.exec(l);
    if (m && !decisions.has(m[1])) decisions.set(m[1], m[2].trim());
  }
  const reqs = requirementTexts(dir);
  const tickets = readTickets(dir);
  const fallback = bestArea(areas, changed);
  const next = new Map();
  const nextId = (a, kind) => {
    const key = `${a.prefix}-${kind}`;
    if (!next.has(key)) {
      next.set(key, Math.max(0, ...a.entries.map((e) => AREA_ID.exec(e.id)).filter((m) => m && m[1] === a.prefix && m[2] === kind).map((m) => Number(m[3]))) + 1);
    }
    const n = next.get(key);
    next.set(key, n + 1);
    return `${a.prefix}-${kind}${n}`;
  };
  const out = [];
  for (const id of missing) {
    if (replacing.has(id)) continue;
    const isD = id.startsWith('D');
    const text = String((isD ? decisions.get(id) : reqs.get(id)) ?? '').replace(new RegExp(`^${id.replace('.', '\\.')}\\s+`), '').trim();
    if (!text) continue;
    const own = isD ? [] : tickets.filter((t) => t.requirements.some((r) => r.id === id)).flatMap(filesOfTicket);
    const area = (own.length && bestArea(areas, own)) || fallback;
    if (!area || !PREFIX.test(area.prefix)) continue;
    const kind = isD ? 'D' : 'R';
    const entry = nextId(area, kind);
    out.push({ id, file: area.file, entry, line: `- ${entry} ${text.replace(/[.\s]+$/, '')}. (from ${topicId} ${id})` });
  }
  return out;
}

export function writeDraft(work, drafts) {
  const byFile = new Map();
  for (const d of drafts) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
  for (const [file, list] of byFile) {
    const abs = join(work, file);
    const lines = read(abs).split(/\r?\n/);
    for (const kind of ['D', 'R']) {
      const add = list.filter((d) => d.entry.split('-')[1].startsWith(kind)).map((d) => d.line);
      if (!add.length) continue;
      const head = lines.findIndex((l) => new RegExp(`^##\\s+${kind === 'D' ? 'Decisions' : 'Requirements'}\\s*$`, 'i').test(l));
      if (head < 0) { lines.push('', `## ${kind === 'D' ? 'Decisions' : 'Requirements'}`, ...add); continue; }
      let at = head + 1;
      for (let i = head + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) if (ENTRY.test(lines[i])) at = i + 1;
      lines.splice(at, 0, ...add);
    }
    writeFileSync(abs, lines.join('\n'));
  }
}

export function recordBlock(dir, work, topicId) {
  if (!recordLevel(dir)) return { applies: false, reason: NOT_RECORD_LEVEL };
  const { skipped } = readRecordFile(dir);
  if (!work) return { work_dir: null, areas: [], touched: [], uncovered: [], missing: topicIds(dir).ids.filter((id) => !skipped.has(id)), draft: [] };
  const s = recordState(dir, work, topicId, skipped);
  const changed = changedFiles(work) ?? [];
  const touched = s.areas.filter((a) => changed.some((f) => a.paths.some((p) => covers(p, f))))
    .map((a) => ({ area: a.area, file: a.file, entries: a.entries.filter((e) => e.state === 'in force').map((e) => e.id) }));
  const uncovered = changed.filter((f) => !TEST_FILE.test(f) && !f.startsWith('docs/') && !s.areas.some((a) => a.paths.some((p) => covers(p, f))));
  const draft = draftEntries(dir, topicId, s.areas, s.missing, changed).map(({ id, file, line }) => ({ id, file, line }));
  return { work_dir: work, areas: s.areas.map((a) => a.file), touched, uncovered, missing: s.missing, draft };
}

export function draftFor(dir, work, topicId, skipped) {
  const s = recordState(dir, work, topicId, skipped);
  return draftEntries(dir, topicId, s.areas, s.missing, changedFiles(work) ?? []);
}

export function commitRecord(work, topicId) {
  const run = (args, input) => {
    const r = spawnSync('git', args, { cwd: work, encoding: 'utf8', input, windowsHide: true });
    if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.error?.message ?? r.stderr ?? r.stdout ?? '').trim()}`);
    return r.stdout.trim();
  };
  run(['add', '-A', '--', AREAS_DIR]);
  if (!run(['diff', '--cached', '--name-only', '--', AREAS_DIR])) return null;
  const msg = `docs(cx): decisions and requirements of ${topicId}`;
  const tr = String(process.env.CX_COMMIT_TRAILERS ?? '').replace(/\\n/g, '\n').trim();
  run(['commit', '-q', '-F', '-', '--', AREAS_DIR], tr ? `${msg}\n\n${tr}\n` : `${msg}\n`);
  return run(['rev-parse', '--short', 'HEAD']);
}

export function recordMarkdown(topicId, date, ids, carried, skipped) {
  return [
    `# Record of ${topicId}`, '',
    `Written by cx-state converge --docs on ${date}: the entry of docs/areas that carries each decision and requirement of the topic, or why it is skipped.`, '',
    ...ids.map((id) => (carried.has(id) ? `- ${id} -> ${[...new Set(carried.get(id))].join(', ')}` : `- ${id} skipped: ${skipped.get(id)}`)), '',
  ].join('\n');
}
