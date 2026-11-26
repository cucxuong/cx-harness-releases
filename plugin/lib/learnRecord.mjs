import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cxHome } from './paths.mjs';

export const learnFile = (home = cxHome()) => join(home, 'state', 'learn.jsonl');

export function learnSessions(home = cxHome()) {
  const out = new Set();
  const file = learnFile(home);
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.session === 'string' && r.session) out.add(r.session);
    } catch {}
  }
  return out;
}
