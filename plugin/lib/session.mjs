import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { append } from './ledger.mjs';
import { cxHome } from './paths.mjs';
import { readSession } from './project.mjs';

export { readSession };

const file = (id) => join(cxHome(), 'state', 'sessions', `${id}.json`);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function updateSession(id, patch) {
  const cur = readSession(id) ?? {};
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch)) next[k] = isObj(v) && isObj(cur[k]) ? { ...cur[k], ...v } : v;
  const f = file(id);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, f);
  return next;
}

export function rebindOnClear(newId, cli) {
  if (!cli?.pid || !cli.start) return null;
  const dir = dirname(file(newId));
  let best = null;
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const id = f.endsWith('.json') ? f.slice(0, -5) : null;
    if (!id || id === newId) continue;
    const s = readSession(id);
    if (!s?.spec || s.cli_pid !== cli.pid || s.cli_start !== cli.start) continue;
    const mtime = statSync(join(dir, f)).mtimeMs;
    if (!best || mtime > best.mtime) best = { id, s, mtime };
  }
  if (!best) return null;
  const { spec, workspace, coordinator } = best.s;
  updateSession(newId, { spec, ...(workspace !== undefined && { workspace }), ...(coordinator === true && { coordinator }), cli_pid: cli.pid, cli_start: cli.start });
  updateSession(best.id, { spec: null });
  return best.id;
}

export function noteModel(id, model) {
  const s = readSession(id);
  if (!s?.spec || !model) return { reset: false };
  const m = s.model?.spec === s.spec ? s.model : null;
  if (!m) {
    updateSession(id, { model: { spec: s.spec, first: model, last: model } });
    return { reset: false, first: model };
  }
  if (m.last === model) return { reset: false };
  const ev = append(join(s.spec, 'ledger.jsonl'), { type: 'cache.reset', session: id, from: m.last, to: model, first: m.first });
  updateSession(id, { model: { last: model } });
  return { reset: true, event: ev.id, from: m.last, to: model };
}

export function logHookError(hook, err) {
  try {
    append(join(cxHome(), 'ledger', 'hook-errors.jsonl'), { type: 'hook.error', hook, message: String(err?.message ?? err) });
  } catch { }
}

export async function readStdinJson() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  return JSON.parse(raw);
}
