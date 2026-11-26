export const WORK = [
  {
    id: 'product',
    title: 'New product',
    order: [
      'the prototype, as the one source',
      'the interface shell on fake data',
      'the API contract, taken from the interface shell',
      'the backend, one user flow at a time',
      'a minimal CI from the first day',
    ],
    approved: 'the prototype that is the source, and the order of the user flows',
    evidence: 'every user flow runs from the interface to real data',
    checked: 'held by the Acceptance lines (one per flow) and the step `walkthrough`',
    steps: [
      { id: 'api-contract', when: 'during', title: 'approves the API contract taken from the interface shell, before the backend starts' },
      { id: 'walkthrough', when: 'before done', title: 'walks every flow on the build that runs on real data' },
    ],
  },
  {
    id: 'feature',
    title: 'New feature',
    order: [
      'the prototype first, when the feature touches the interface',
      'the interface',
      'the backend of that flow only',
    ],
    approved: 'the flow the feature adds',
    evidence: 'tests of the new flow; the older flows unchanged',
    checked: 'held by the evidence of each ticket and the gate',
    steps: [
      { id: 'prototype', when: 'design', title: 'approves the changed prototype before the code of the interface' },
      { id: 'look', when: 'before done', title: 'looks at the new flow on a running build or in the shots' },
    ],
  },
  {
    id: 'bugfix',
    title: 'Bug fix',
    order: [
      'a test that reproduces the bug and fails',
      'the root cause',
      'the fix',
      'the same test green',
    ],
    approved: 'how the bug shows',
    evidence: 'the reproducing test, red before the fix and green after',
    checked: 'by code: a ticket with `tdd: yes` whose red run is recorded before its green run',
    exec: 'The task with `tdd: yes` records its failing run before the fix. `cx-git finish` refuses a topic without it.',
    steps: [
      { id: 'cause', when: 'before done', title: 'reads the root cause and the reproducing test in the pull request' },
    ],
  },
  {
    id: 'migration',
    title: 'Data migration',
    order: [
      'a backup',
      'a dry run on a copy',
      'the migration',
      'the reconcile of before and after',
      'the way back kept; no feature work in the same topic',
    ],
    approved: 'the migration plan: where the backup is, what the reconcile compares, how to go back',
    evidence: 'counts and hashes equal before and after',
    checked: 'by code: `evidence/reconcile.md`, a table `| what | before | after |` with equal cells in every row',
    exec: '`evidence/reconcile.md` holds a table `| what | before | after |` read from the real data after the run. `cx-git finish` refuses a topic without it.',
    userOnly: true,
    steps: [
      { id: 'run', when: 'during', title: 'saw the result of the dry run on the copy and ordered the run on the real data' },
      { id: 'reconcile', when: 'before done', title: 'confirms the reconcile of the real data' },
    ],
  },
  {
    id: 'upgrade',
    title: 'Library or platform upgrade',
    order: [
      'one thing at a time, on its own branch',
      'the full tests',
      'the compare of the interface shots',
    ],
    approved: 'what is upgraded, and to which version',
    evidence: 'the full tests green; no shot differs unless intended',
    checked: 'held by the gate and by the golden rule of `cx-git merge` (each changed shot reviewed)',
    steps: [],
  },
  {
    id: 'refactor',
    title: 'Refactor',
    order: [
      'the full tests green before the first change',
      'moves apart from changes of content',
      'the full tests green after',
    ],
    approved: 'the scope: what moves, what is not touched',
    evidence: 'the same tests with the same result',
    checked: 'by code: a green gate run of the full tests recorded before the first ticket that changes a product file ends '
      + '(a ticket that touches only setup files, such as package.json, a lock file, knip.json, tsconfig*.json, *.config.* or .gitignore, '
      + 'does not count as a change); the run after is the gate',
    exec: 'Before the first task run the full tests as a gate: `cx-exec run <dir> <first task id> --gate -- "<test-full>"`; '
      + 'red: stop and tell the user. `cx-git finish` refuses a topic without that run.',
    steps: [],
  },
  {
    id: 'optimize',
    title: 'Speed or cost',
    order: [
      'measure',
      'change one thing',
      'measure again',
    ],
    approved: 'the metric, the command that measures it and the target',
    evidence: 'the metric before and after',
    checked: 'by code: `evidence/measure.md`, a table `| metric | before | after |` with a number in both cells',
    exec: '`evidence/measure.md` holds a table `| metric | before | after |`. `cx-git finish` refuses a topic without it.',
    steps: [
      { id: 'keep', when: 'before done', title: 'reads the metric before and after and decides to keep or drop the change' },
    ],
  },
];

const SETUP_FILE = /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|knip\.json|tsconfig.*\.json|.*\.config\..*|\.gitignore)$/;

export function isProductChange(files) {
  const paths = String(files ?? '').split(/[\s,]+/).filter(Boolean);
  if (!paths.length) return true;
  return paths.some((p) => !SETUP_FILE.test(p.replace(/\\/g, '/').split('/').pop()));
}

export const WORK_IDS = WORK.map((w) => w.id);

export const workKind = (id) => WORK.find((w) => w.id === String(id ?? '').trim()) ?? null;

export const topicWork = (fm) => (fm?.level === 'spike' ? null : workKind(fm?.work));

export function readSteps(fm) {
  try {
    const a = JSON.parse(fm?.steps || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}
