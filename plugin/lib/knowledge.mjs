import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cxHome } from './paths.mjs';
import { folderDataDir, folderOf, resolveProject } from './project.mjs';

export const TIER_NAMES = ['project', 'group', 'workspace', 'global'];
export const PREFIX = { global: 'g', workspace: 'w', group: 'grp', project: 'p' };
const FILE_RE = /^K(\d+)-.*\.md$/;
const STOP = new Set(
  ('a an and are as at be but by for from has have how if in into is it its of on or that the this to was were will with ' +
    'we you not no do does did can should so than then there these those what when where which who why ' +
    'va la cua cho cac mot nhung trong khi thi ma den tu voi duoc khong co').split(/\s+/),
);

const today = () => new Date().toISOString().slice(0, 10);

export function tiersFor({ cwd, sessionId } = {}) {
  const tiers = [];
  const ws = resolveProject({ cwd, sessionId });
  if (ws) {
    const info = cwd ? folderOf(ws.path, cwd) : null;
    if (info) {
      tiers.push({ tier: 'project', dir: join(folderDataDir(ws.path, info.name), 'knowledge') });
      if (info.group) tiers.push({ tier: 'group', dir: join(ws.path, 'groups', info.group, 'knowledge') });
    }
    tiers.push({ tier: 'workspace', dir: join(ws.path, 'knowledge') });
  }
  tiers.push({ tier: 'global', dir: join(cxHome(), 'knowledge') });
  return tiers;
}


const KNOWN = new Set(['id', 'type', 'tier', 'title', 'applies_to', 'confidence', 'hits', 'created', 'last_used', 'source', 'supersedes']);

function parseEntry(text, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const f = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) f[kv[1]] = kv[2].trim();
  }
  const json = (v, d) => {
    try {
      return v === undefined ? d : JSON.parse(v);
    } catch {
      return d;
    }
  };
  if (!f.id) return null;
  const extra = {};
  for (const [k, v] of Object.entries(f)) if (!KNOWN.has(k)) extra[k] = json(v, v);
  return {
    ...extra,
    id: f.id,
    type: f.type || 'lesson',
    tier: f.tier,
    title: json(f.title, f.title ?? ''),
    applies_to: json(f.applies_to, {}) ?? {},
    confidence: Number(f.confidence ?? 0.5),
    hits: Number(f.hits ?? 0),
    created: f.created,
    last_used: f.last_used,
    source: f.source,
    supersedes: json(f.supersedes, []),
    body: m[2].trim(),
    file,
  };
}

export function serialize(e) {
  const lines = [
    '---',
    `id: ${e.id}`,
    `type: ${e.type}`,
    `tier: ${e.tier}`,
    `title: ${JSON.stringify(e.title)}`,
    `applies_to: ${JSON.stringify(e.applies_to ?? {})}`,
    `confidence: ${e.confidence}`,
    `hits: ${e.hits}`,
    `created: ${e.created}`,
    `last_used: ${e.last_used}`,
  ];
  if (e.source) lines.push(`source: ${String(e.source).replace(/\r?\n/g, ' ')}`);
  lines.push(`supersedes: ${JSON.stringify(e.supersedes ?? [])}`);
  for (const [k, v] of Object.entries(e)) {
    if (!KNOWN.has(k) && k !== 'body' && k !== 'file' && v !== undefined) lines.push(`${k}: ${JSON.stringify(v)}`);
  }
  lines.push('---', e.body, '');
  return lines.join('\n');
}

export function readEntries(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .map((f) => parseEntry(readFileSync(join(dir, f), 'utf8'), f))
    .filter(Boolean)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

function slugify(s) {
  const slug = String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return slug || 'entry';
}

export function rebuildIndex(dir) {
  mkdirSync(dir, { recursive: true });
  const rows = readEntries(dir).map((e) => `${e.id} | ${e.type} | ${e.title} | ${e.confidence} | ${e.hits} | ${e.last_used}`);
  writeFileSync(join(dir, 'INDEX.md'), '# Knowledge index\n\nid | type | title | confidence | hits | last_used\n\n' + rows.join('\n') + (rows.length ? '\n' : ''));
  return rows.length;
}

export function writeEntry(dir, entry) {
  mkdirSync(dir, { recursive: true });
  const existing = readEntries(dir);
  const id = entry.id || `K${existing.reduce((n, e) => Math.max(n, Number(e.id.slice(1))), 0) + 1}`;
  const old = existing.find((e) => e.id === id);
  const e = {
    type: 'lesson', tier: 'project', applies_to: {}, confidence: 0.5, hits: 0, supersedes: [], body: '',
    created: today(), last_used: today(), ...entry, id,
  };
  e.body = String(e.body).trim();
  e.title = String(e.title).replace(/\r?\n/g, ' ').trim();
  const file = `${id}-${slugify(e.title)}.md`;
  writeFileSync(join(dir, file), serialize(e));
  if (old && old.file !== file) unlinkSync(join(dir, old.file));
  rebuildIndex(dir);
  return { ...e, file };
}

export function deleteEntry(dir, id) {
  const e = readEntries(dir).find((x) => x.id === id);
  if (!e) return false;
  unlinkSync(join(dir, e.file));
  rebuildIndex(dir);
  return true;
}


export function words(text) {
  const out = new Set();
  for (const w of String(text ?? '').normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 2 && !STOP.has(w)) out.add(w);
  }
  return out;
}

const globRe = (g) =>
  new RegExp(
    '^' +
      String(g).replace(/\\/g, '/').replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') +
      '(/.*)?$',
    'i',
  );

function appliesScore(e, stack, paths) {
  const a = e.applies_to ?? {};
  let s = 0;
  const st = (a.stack ?? []).map((x) => String(x).toLowerCase());
  if (st.length && stack.length) {
    const q = new Set(stack.map((x) => String(x).toLowerCase()));
    if (st.some((x) => q.has(x))) s = 1;
  }
  if ((a.paths ?? []).length && paths.length) {
    const res = a.paths.map(globRe);
    const norm = paths.map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, ''));
    if (norm.some((p) => res.some((r) => r.test(p)))) s = 1;
  }
  return s;
}

const DAY = 86400000;

export const isTriggered = (e) => e?.type === 'convention' && Array.isArray(e.triggers) && e.triggers.some((t) => typeof t === 'string' && t);

export function triggeredConventions(tiers) {
  const out = [];
  for (const t of tiers) for (const e of readEntries(t.dir)) if (isTriggered(e)) out.push({ ref: `${PREFIX[t.tier]}:${e.id}`, triggers: e.triggers.filter((x) => typeof x === 'string' && x) });
  return out;
}

export function conventionBody(ref, tiers) {
  const r = resolveRef(ref, tiers);
  const e = r && readEntries(r.dir).find((x) => x.id === r.id);
  return isTriggered(e) ? e.body : null;
}

export function supersededMap(entries) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const wins = (a, b) => {
    const d = (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0);
    return d ? d > 0 : Number(a.id.slice(1)) > Number(b.id.slice(1));
  };
  const out = new Map();
  for (const e of entries) {
    for (const id of e.supersedes ?? []) {
      if (id === e.id) continue;
      const other = byId.get(id);
      if (other && (other.supersedes ?? []).includes(e.id) && wins(other, e)) continue;
      out.set(id, e.id);
    }
  }
  return out;
}

export function search({ tiers, text = '', stack = [], paths = [], limit = 5, now = Date.now(), skip }) {
  const q = words(text);
  const results = [];
  tiers.forEach((t, order) => {
    const entries = readEntries(t.dir);
    const superseded = supersededMap(entries);
    for (const e of entries) {
      if (superseded.has(e.id) || skip?.(e)) continue;
      const ew = words(`${e.title} ${e.body} ${(e.applies_to?.stack ?? []).join(' ')}`);
      let overlap = 0;
      for (const w of q) if (ew.has(w)) overlap++;
      const kw = q.size ? overlap / q.size : 0;
      const ap = appliesScore(e, stack, paths);
      if (!kw && !ap) continue;
      const age = Math.max(0, (now - Date.parse(e.last_used || e.created || 0)) / DAY) || 0;
      const recency = Math.exp(-age / 90);
      const score = 0.35 * ap + 0.4 * kw + 0.15 * e.confidence + 0.1 * recency;
      results.push({ ...e, tier: t.tier, dir: t.dir, ref: `${PREFIX[t.tier]}:${e.id}`, score: Math.round(score * 1e4) / 1e4, order });
    }
  });
  results.sort((a, b) => b.score - a.score || a.order - b.order);
  return results.slice(0, limit);
}


export function resolveRef(ref, tiers) {
  const m = /^(g|w|grp|p):(K\d+)$/.exec(String(ref));
  if (!m) return null;
  const tier = Object.keys(PREFIX).find((k) => PREFIX[k] === m[1]);
  const t = tiers.find((x) => x.tier === tier);
  return t ? { tier, dir: t.dir, id: m[2] } : null;
}

export function hit(dir, id) {
  const e = readEntries(dir).find((x) => x.id === id);
  if (!e) return null;
  return writeEntry(dir, { ...e, hits: e.hits + 1, last_used: today() });
}
