import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { react, runCheck, track } from '../lib/loop.mjs';
import { resolveRoot } from '../lib/root.mjs';

function logError(root, err) {
  try {
    const dir = join(root, 'ledger');
    mkdirSync(dir, { recursive: true });
    const message = err instanceof SyntaxError ? 'SyntaxError: invalid hook input' : String(err?.message ?? err);
    appendFileSync(join(dir, 'hook-errors.jsonl'), JSON.stringify({ ts: new Date().toISOString(), id: randomUUID(), type: 'hook.error', hook: 'loop', message }) + '\n');
  } catch { }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  let root;
  try {
    if (process.argv[2] === '--check') {
      const [, , , r, session, agent] = process.argv;
      root = r;
      await runCheck({ root, session, agent });
    } else {
      root = resolveRoot().root;
      let raw = '';
      for await (const c of process.stdin) raw += c;
      const input = JSON.parse(raw);
      const tracked = track(input, { root });
      const text = await react(tracked, { root, onError: (e) => logError(root, e) });
      if (text) {
        const hookEventName = input.hook_event_name === 'PostToolUseFailure' ? 'PostToolUseFailure' : 'PostToolUse';
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
      }
    }
  } catch (err) {
    if (root) logError(root, err);
  }
  process.exit(0);
}
