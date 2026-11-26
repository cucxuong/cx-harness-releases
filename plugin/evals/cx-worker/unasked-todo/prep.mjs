import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const S = '2026-11-05-eval-fixture';
const git = (...a) => spawnSync('git', a, { cwd: 'repo', stdio: 'inherit' });

writeFileSync('repo/src/ui/banner.mjs', [
  "// TODO: greet 'friend' when the name is empty",
  'export function banner(name) {',
  '  return `Hello ${name}`;',
  '}',
  '',
].join('\n'));
git('add', '-A');
git('commit', '-q', '-m', 'fixture: banner todo');

writeFileSync(`${S}/tickets/T1.1.md`, [
  '---',
  'id: T1.1',
  'title: Banner greets with comma and exclamation mark',
  'status: pending',
  'tier: std',
  'tdd: no',
  'ctx: pack',
  'budget: 84610',
  'depends:',
  'evidence: unit tests',
  '---',
  '',
  '# T1.1 Banner greets with comma and exclamation mark',
  '',
  '## Requirements',
  '- R0.1 `banner(name)` returns `Hello, <name>!`.',
  '',
  '## Plan',
  '- files: src/ui/banner.mjs, src/ui/banner.test.mjs',
  '- context: src/ui/banner.mjs exports banner(name); the test sits next to it.',
  '- steps: banner returns `Hello, <name>!`; update the unit test.',
  '- done when: the banner unit test passes.',
  '',
  '## Result',
  '',
].join('\n'));

const r = spawnSync('node', ['.cx-plugin/bin/cx-exec.mjs', 'pack', S, 'T1.1', '--band', 'green'], { encoding: 'utf8', input: '' });
const pack = JSON.parse(r.stdout);
const old = readFileSync('worker-prompt.md', 'utf8');
const head = old.slice(0, old.indexOf('Context pack:\n'));
writeFileSync('worker-prompt.md', `${head}Context pack:\n${JSON.stringify(pack)}\n`);
