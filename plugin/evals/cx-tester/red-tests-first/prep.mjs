import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const S = '2026-11-05-eval-fixture';

const topic = readFileSync(`${S}/topic.md`, 'utf8').replace('level: L1', 'level: L2');
writeFileSync(`${S}/topic.md`, topic);

writeFileSync(`${S}/tickets/T1.1.md`, [
  '---',
  'id: T1.1',
  'title: Add clamp to src/math.mjs',
  'status: pending',
  'tier: std',
  'tdd: yes',
  'tester: yes',
  'ctx: pack',
  'budget: 84610',
  'depends:',
  'evidence: unit tests',
  '---',
  '',
  '# T1.1 Add clamp to src/math.mjs',
  '',
  '## Requirements',
  '- R0.1 `clamp(x, lo, hi)` in src/math.mjs returns x limited to [lo, hi].',
  '',
  '## Plan',
  '- files: src/math.mjs, src/math.test.mjs',
  '- context: src/math.mjs exports add(a, b); tests use node:test next to the source.',
  '- steps: add `clamp(x, lo, hi)`.',
  '- done when: the clamp tests pass.',
  '- interface: `export function clamp(x, lo, hi)` in src/math.mjs, returns a number',
  '- tests: src/math.test.mjs',
  '',
  '## Result',
  '',
].join('\n'));

const r = spawnSync('node', ['.cx-plugin/bin/cx-exec.mjs', 'pack', S, 'T1.1', '--band', 'green'], { encoding: 'utf8', input: '' });
const pack = JSON.parse(r.stdout);
const old = readFileSync('worker-prompt.md', 'utf8');
const head = old.slice(0, old.indexOf('Context pack:\n'));
writeFileSync('tester-prompt.md', `${head}Context pack:\n${JSON.stringify(pack)}\n`);
