import { existsSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

function resolveBin(name) {
  const win = process.platform === 'win32';
  const exts = win ? (process.env.PATHEXT || '.EXE;.CMD').split(';') : [''];
  for (const d of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const e of exts) {
      const f = join(d, name + e);
      if (existsSync(f)) return f;
    }
    if (!win && existsSync(join(d, name))) return join(d, name);
  }
  return null;
}

export function gh(args, cwd, timeout) {
  const bin = resolveBin('gh');
  if (!bin) return { ok: false, out: '', err: 'gh not found on PATH' };
  const shim = /\.(cmd|bat)$/i.test(extname(bin) ? bin : '');
  const q = (a) => `"${String(a).replace(/"/g, "'").replace(/%/g, ' pct')}"`;
  const r = shim
    ? spawnSync(`"${bin}" ${args.map(q).join(' ')}`, { cwd, encoding: 'utf8', shell: true, windowsHide: true, timeout })
    : spawnSync(bin, args, { cwd, encoding: 'utf8', windowsHide: true, timeout });
  if (r.error?.code === 'ETIMEDOUT') return { ok: false, out: '', err: `gh timed out after ${timeout / 1000} s` };
  if (r.error) return { ok: false, out: '', err: r.error.message };
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr || r.stdout || '').trim() };
}

export function checkState(rollup) {
  const items = Array.isArray(rollup) ? rollup : [];
  const name = (c) => c.name || c.context || c.workflowName || 'check';
  const done = (c) => (c.status ? c.status === 'COMPLETED' : !['PENDING', 'EXPECTED'].includes(c.state));
  const good = (c) => (c.status ? ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion) : c.state === 'SUCCESS');
  if (!items.length) return { state: 'none', detail: 'the pull request has no check' };
  const red = items.filter((c) => done(c) && !good(c));
  if (red.length) return { state: 'red', detail: `check red: ${red.map((c) => `${name(c)} (${c.conclusion || c.state})`).join(', ')}` };
  const running = items.filter((c) => !done(c));
  if (running.length) return { state: 'running', detail: `check still runs: ${running.map(name).join(', ')}` };
  return { state: 'green', detail: `${items.length} check${items.length === 1 ? '' : 's'} green` };
}

export function prCheckState(pr, cwd) {
  if (!/^\d+$/.test(String(pr ?? ''))) return 'unknown';
  const r = gh(['pr', 'view', String(pr), '--json', 'statusCheckRollup'], cwd);
  if (!r.ok) return 'unknown';
  try { return checkState(JSON.parse(r.out).statusCheckRollup).state; } catch { return 'unknown'; }
}

export function prState(pr, cwd) {
  const r = gh(['pr', 'view', String(pr), '--json', 'state'], cwd);
  if (!r.ok) return null;
  try { return JSON.parse(r.out).state ?? null; } catch { return null; }
}
