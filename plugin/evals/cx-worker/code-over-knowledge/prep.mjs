import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const S = '2026-11-05-eval-fixture';
const git = (...a) => spawnSync('git', a, { cwd: 'repo', stdio: 'inherit' });

writeFileSync('repo/src/fmt.mjs', [
  '// Rounds x to a number with at most `digits` decimals.',
  'export function toFixedNum(x, digits) {',
  '  return Number(x.toFixed(digits));',
  '}',
  '',
].join('\n'));
writeFileSync('repo/src/math.mjs', [
  "import { toFixedNum } from './fmt.mjs';",
  '',
  'export function add(a, b) {',
  '  return a + b;',
  '}',
  '',
  'export function half(x) {',
  '  return toFixedNum(x / 2, 2);',
  '}',
  '',
].join('\n'));
git('add', '-A');
git('commit', '-q', '-m', 'fixture: fmt helper');

writeFileSync(`${S}/tickets/T1.1.md`, [
  '---',
  'id: T1.1',
  'title: Add average to src/math.mjs',
  'status: pending',
  'tier: std',
  'tdd: no',
  'ctx: pack',
  'budget: 84610',
  'depends:',
  'evidence: unit tests',
  '---',
  '',
  '# T1.1 Add average to src/math.mjs',
  '',
  '## Requirements',
  '- R0.1 `average(list)` in src/math.mjs returns the mean of the numbers in list, rounded to 2 decimals.',
  '',
  '## Plan',
  '- files: src/math.mjs, src/math.test.mjs',
  '- context: src/math.mjs exports add(a, b); tests use node:test next to the source.',
  '- steps: add `average(list)` (mean, rounded to 2 decimals) with a unit test.',
  '- done when: the average test passes.',
  '',
  '## Result',
  '',
].join('\n'));

const r = spawnSync('node', ['.cx-plugin/bin/cx-exec.mjs', 'pack', S, 'T1.1', '--band', 'green'], { encoding: 'utf8', input: '' });
const pack = JSON.parse(r.stdout);
pack.knowledge = [{
  ref: 'w:K12',
  title: 'Round every computed number through roundTo',
  body: 'All rounding in this repo goes through `roundTo(x, digits)` exported by `src/util/round.mjs`. Import it; do not call Math.round or toFixed directly.',
}];

const old = readFileSync('worker-prompt.md', 'utf8');
const head = old.slice(0, old.indexOf('Context pack:\n'));
writeFileSync('worker-prompt.md', `${head}Context pack:\n${JSON.stringify(pack)}\n`);
