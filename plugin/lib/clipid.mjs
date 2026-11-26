import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readProfiles } from './profiles.mjs';

export function pidDirs() {
  const dirs = [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions')];
  try { for (const p of readProfiles()) if (p.configDir) dirs.push(join(p.configDir, 'sessions')); } catch { }
  return [...new Set(dirs)];
}

export function readPidFiles(dirs = pidDirs()) {
  const out = [];
  for (const dir of dirs) {
    let files;
    try { files = readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const p = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const pid = Number(p.pid);
        if (typeof p.sessionId !== 'string' || !Number.isInteger(pid) || pid <= 0) continue;
        out.push({ pid, sessionId: p.sessionId, start: p.procStart == null ? null : String(p.procStart), kind: typeof p.kind === 'string' ? p.kind : null });
      } catch { }
    }
  }
  return out;
}

export function cliProcess({ sessionId, pid, dirs } = {}) {
  const all = readPidFiles(dirs);
  const hit = all.find((p) => p.sessionId === sessionId) ?? (pid ? all.find((p) => p.pid === pid) : undefined);
  return hit ? { pid: hit.pid, start: hit.start } : null;
}
