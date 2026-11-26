import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { awayState, permissionDenied, recordDenied, unattended } from '../lib/away.mjs';
import { append } from '../lib/ledger.mjs';
import { cxHome } from '../lib/paths.mjs';

const LEFT_TO_USER = new Set(['AskUserQuestion', 'ExitPlanMode']);

export function decidePermission(input) {
  if (!input || input.permission_mode === 'bypassPermissions' || LEFT_TO_USER.has(input.tool_name)) return null;
  const st = awayState(input.session_id);
  if (!unattended(st)) return null;
  recordDenied(input.session_id, input.tool_name, input.tool_input);
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: permissionDenied(st) } } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    let raw = '';
    for await (const c of process.stdin) raw += c;
    const out = decidePermission(JSON.parse(raw));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    try { append(join(cxHome(), 'ledger', 'hook-errors.jsonl'), { hook: 'permission', error: String(e?.message ?? e) }); } catch {}
  }
  process.exit(0);
}
