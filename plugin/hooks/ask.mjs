import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { awayState, questionDenied, unattended } from '../lib/away.mjs';
import { append } from '../lib/ledger.mjs';
import { cxHome } from '../lib/paths.mjs';

export function decideQuestion(input) {
  if (input?.tool_name !== 'AskUserQuestion') return null;
  const st = awayState(input.session_id);
  if (!unattended(st)) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: questionDenied(st) } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    let raw = '';
    for await (const c of process.stdin) raw += c;
    const out = decideQuestion(JSON.parse(raw));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    try { append(join(cxHome(), 'ledger', 'hook-errors.jsonl'), { hook: 'ask', error: String(e?.message ?? e) }); } catch {}
  }
  process.exit(0);
}
