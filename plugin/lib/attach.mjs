import { existsSync } from 'node:fs';
import { cliProcess } from './clipid.mjs';
import { samePath } from './paths.mjs';
import { readSession, updateSession } from './session.mjs';
import { topicFm } from './topic.mjs';

export function attachSession(id, dir, { coordinator = false } = {}) {
  const cli = cliProcess({ sessionId: id });
  updateSession(id, { spec: dir, coordinator: coordinator ? true : null, ...(cli && { cli_pid: cli.pid, cli_start: cli.start }) });
}

export function attachedElsewhere(id, dir) {
  const cur = readSession(id)?.spec;
  if (!cur || samePath(cur, dir) || !existsSync(cur)) return null;
  const status = topicFm(cur).status;
  return status === 'done' || status === 'abandoned' ? null : cur;
}
