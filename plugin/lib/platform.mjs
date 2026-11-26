import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cxHome } from './paths.mjs';

const URLS = ['https://code.claude.com/docs/en/changelog.md', 'https://code.claude.com/docs/en/changelog'];
const MAX_VERSIONS = 50;
const VER = /\d+\.\d+\.\d+/;

const stateDir = () => join(cxHome(), 'state');
const stateFile = () => join(stateDir(), 'platform.json');

function defaultExec() {
  const r = spawnSync('claude --version', { encoding: 'utf8', shell: true, windowsHide: true, timeout: 15000 });
  return r.status === 0 ? r.stdout : '';
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile(), 'utf8'));
  } catch {
    return {};
  }
}

export function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

export function checkVersion({ exec = defaultExec } = {}) {
  let current = null;
  try {
    current = String(exec('claude --version') ?? '').match(VER)?.[0] ?? null;
  } catch {
    current = null;
  }
  const last = readState().last ?? null;
  return { current, last, changed: !!current && current !== last };
}

const clean = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export function parseChangelog(md) {
  const byVer = new Map();
  let cur = null;
  for (const raw of String(md).split(/\r?\n/)) {
    const line = raw.trimEnd();
    const head = line.match(/^#{1,6}\s+.*?(\d+\.\d+\.\d+)/) || line.match(/<Update\b[^>]*label=["'][^"']*?(\d+\.\d+\.\d+)/);
    if (head) {
      cur = byVer.get(head[1]) ?? { version: head[1], items: [] };
      byVer.set(head[1], cur);
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.*\S)/);
    if (cur && item) cur.items.push(clean(item[1]));
  }
  return [...byVer.values()].sort((a, b) => cmpVersion(b.version, a.version));
}

async function getText(fetchImpl) {
  let err;
  for (const url of URLS) {
    try {
      const res = await fetchImpl(url);
      if (res.ok) return await res.text();
      err = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) {
      err = e;
    }
  }
  throw err ?? new Error('changelog fetch failed');
}

export async function fetchChangelog({ since, fetchImpl = globalThis.fetch } = {}) {
  const md = await getText(fetchImpl);
  const entries = parseChangelog(md)
    .filter((e) => !since || cmpVersion(e.version, since) > 0)
    .slice(0, MAX_VERSIONS);
  const dir = join(stateDir(), 'changelog');
  mkdirSync(dir, { recursive: true });
  for (const e of entries) writeFileSync(join(dir, `${e.version}.json`), JSON.stringify(e, null, 2) + '\n');
  return entries;
}

export async function run(argv = [], { exec, fetchImpl } = {}) {
  const st = checkVersion({ exec });
  let res = { ok: !!st.current, ...st };
  if (!st.current) res.error = 'claude --version failed';
  else if (argv.includes('--fetch')) {
    try {
      res.entries = await fetchChangelog({ since: st.last, fetchImpl });
      mkdirSync(stateDir(), { recursive: true });
      writeFileSync(stateFile(), JSON.stringify({ last: st.current, checked: new Date().toISOString() }, null, 2) + '\n');
    } catch (e) {
      res = { ...res, ok: false, error: String(e.message ?? e) };
    }
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  return res;
}
