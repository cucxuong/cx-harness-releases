import { existsSync, readFileSync } from 'node:fs';
import { ANSI } from './gateSummary.mjs';

const HEAD = /^\s+\d+\) (?:\[[^\]]+\] › )?(\S.*?):(\d+):\d+ › (.*)$/;
const CRASH = /^\s*Error: worker process exited unexpectedly\b/;
const NOT_RUN = /^\s*[1-9]\d* (?:did not run|interrupted)\b/m;
const STOP = /^(?:&&|\|\||\||;)/;
const REDIRECT = /^(?:\d*>>?|&>|<)/;
const BARE_REDIRECT = /^(?:\d*>>?|&>|<)$/;
const VALUED = new Set([
  '-j', '--workers', '--reporter', '--retries', '--timeout', '--global-timeout', '-c', '--config', '--output',
  '--max-failures', '--repeat-each', '--trace', '--tsconfig', '--browser', '--project', '-g', '--grep', '--grep-invert', '--shard',
]);

const plain = (output) => String(output ?? '').replace(ANSI, '');

function failures(text) {
  const lines = text.split(/\r?\n/);
  const seen = new Map();
  lines.forEach((l, i) => {
    const m = HEAD.exec(l);
    if (!m) return;
    const file = m[1].replace(/\\/g, '/');
    const c = { file, line: Number(m[2]), title: m[3].replace(/\s*─+\s*$/, '').trim() };
    const next = lines.slice(i + 1).find((x) => x.trim() !== '') ?? '';
    const key = `${file}:${c.line} ${c.title}`;
    const crashed = CRASH.test(next);
    const was = seen.get(key);
    if (!was || (was.crashed && !crashed)) seen.set(key, { c, crashed });
  });
  return [...seen.values()];
}

export const crashedCases = (output) => failures(plain(output)).filter((f) => f.crashed).map((f) => f.c);

export const otherCases = (output) => failures(plain(output)).filter((f) => !f.crashed).map((f) => f.c);

export function rerunPlan(output) {
  const text = plain(output);
  const all = failures(text);
  if (!all.length || all.some((f) => !f.crashed) || NOT_RUN.test(text)) return null;
  const cases = all.map((f) => f.c);
  return { files: [...new Set(cases.map((c) => c.file))], cases };
}

export const caseName = (c) => `${c.file}:${c.line} ${c.title}`;

const counted = (n) => `${n} case${n === 1 ? '' : 's'} rerun after a worker crash`;

export const rerunLine = (cases) => `${counted(cases.length)}: ${cases.map(caseName).join(', ')}`;

export function rerunNote(names, room = Infinity) {
  for (let k = names.length; k > 0; k--) {
    const more = k < names.length ? ` +${names.length - k} more` : '';
    const text = `${counted(names.length)}: ${names.slice(0, k).join(', ')}${more}`;
    if (text.length <= room) return text;
  }
  return counted(names.length);
}

export const countsAfterRerun = (counts, again) =>
  counts && again?.code === 0 ? { ...counts, pass: counts.pass + (counts.fail ?? 0), fail: 0 } : counts;

export function rerunCommand(cmd, files) {
  const text = String(cmd ?? '');
  const m = /(playwright\s+test)(?=\s|$)/.exec(text);
  if (!m) return null;
  const start = m.index + m[0].length;
  const toks = [...text.slice(start).matchAll(/\S+/g)];
  const end = toks.findIndex((t) => STOP.test(t[0]));
  const args = (end < 0 ? toks : toks.slice(0, end)).map((t) => t[0]);
  const tail = end < 0 ? '' : ` ${text.slice(start + toks[end].index)}`;
  const keep = [];
  const redirects = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (REDIRECT.test(a)) redirects.push(...(BARE_REDIRECT.test(a) && k + 1 < args.length ? [a, args[++k]] : [a]));
    else if (VALUED.has(a) && k + 1 < args.length) keep.push(a, args[++k]);
    else if (a.startsWith('-')) keep.push(a);
  }
  return `${text.slice(0, m.index)}${[m[1], ...keep, ...files, ...redirects].join(' ')}${tail}`;
}

export async function rerunCrashed(cmd, logFile, run) {
  const plan = cmd && existsSync(logFile) ? rerunPlan(readFileSync(logFile, 'utf8')) : null;
  const again = plan && rerunCommand(cmd, plan.files);
  if (!again) return null;
  const log = logFile.replace(/(\.log)?$/, '-rerun.log');
  const code = await run(again, log);
  const line = code === 0 ? rerunLine(plan.cases) : `the rerun of ${plan.files.join(' ')} after a worker crash is red (exit ${code}); its output is in ${log}`;
  return { code, cases: plan.cases.map(caseName), log, line };
}
