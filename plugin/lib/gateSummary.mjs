import { closeSync, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export const ANSI =/\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const FAILURE = /FAIL|failed|not ok|✖|×|Error|exited/;
const TAIL = 15;
const MAX_FAILURES = 20;
const MAX_LINE = 240;
const CHUNK = 1024 * 1024;

const clip = (l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}...` : l);

function format(failures, tail, { exit, seconds, log, cached, rerun }) {
  const out = [`exit ${exit} in ${seconds} s${cached ? ' (cached, reused)' : ''}`];
  out.push(...failures.map(clip), ...tail.map(clip));
  if (log) out.push(`log: ${log}`);
  if (rerun) out.push(rerun.line, `rerun log: ${rerun.log}`);
  return out.join('\n');
}

function collector() {
  const failures = [];
  const tail = [];
  let blanks = 0;
  const push = (line) => {
    tail.push(line);
    if (tail.length > TAIL) {
      const gone = tail.shift();
      if (failures.length < MAX_FAILURES && FAILURE.test(gone)) failures.push(gone);
    }
  };
  return {
    failures,
    tail,
    add(raw) {
      const line = raw.replace(ANSI, '');
      if (line.trim() === '') {
        blanks++;
        return;
      }
      for (; blanks > 0; blanks--) push('');
      push(line);
    },
  };
}

export function gateSummary(text, opts = {}) {
  const c = collector();
  for (const l of String(text ?? '').split(/\r?\n/)) c.add(l);
  return format(c.failures, c.tail, opts);
}

export function gateSummaryOfFile(path, opts = {}) {
  const c = collector();
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(CHUNK);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null);
      if (n === 0) break;
      const parts = (rest + decoder.write(buf.subarray(0, n))).split(/\r?\n/);
      rest = parts.pop().slice(0, MAX_LINE * 8);
      for (const l of parts) c.add(l);
    }
    c.add(rest + decoder.end());
  } finally {
    closeSync(fd);
  }
  return format(c.failures, c.tail, opts);
}
