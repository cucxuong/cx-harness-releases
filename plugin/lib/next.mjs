const MERGE_AGAIN = 'run `cx-git merge <dir> --repo <path>` again';

const STOP = 'Call `TaskStop` on the worker, then run `cx-exec stopped <dir> <task-id> --agent <worker id>` '
  + '(kills its tracked `cx-exec run` trees, saves the patch, resets the task files to the start commit); start the retry only after it exits 0. '
  + 'Retry once with a narrower pack: `pack` again, add the stop reasons and "split off what is not essential; finish the smallest working part" '
  + 'to the prompt, `cx-exec start` again. '
  + 'A second stop is a failure: run `cx-exec fail <dir> <task-id> --reason "<one line>"` and follow its `next`.';

const FAIL_SECOND = 'Run `cx-decide task.verdict --input <json>` with {task, failure_tail (last 20 lines), worker_notes}; '
  + 'labels `retry`, `escalate`, `blocked` (no settled answer: pick the label yourself). '
  + 'Act on it, then `cx-state resolve <decision id> <label taken>`. '
  + 'Set `cx-exec status <dir> <task-id> blocked: <reason>`, checkpoint with the question in `--open`, '
  + 'ask the user (recommended: go on with other open tasks; "confidence ~N% (own estimate)") and notify. Keep going with other ready tasks.';

const RECORD_FIX = 'Record missing: write the entries in `docs/areas/` of the work dir, `cx-state converge <dir> --docs`, then the final gate again.';
const FINISH_FIX = {
  'topic.gate': 'Gate not green on the branch content: run the final gate (step 3 of the close).',
  'topic.converged': 'Not converged: steps 1 and 4 of the close (`cx-state converge <dir>`, `--record` after the gate).',
  'topic.kind': 'The evidence of the kind of work is missing (`cx-exec dod <dir> --repo <work dir>` names it): add it.',
  'topic.record': RECORD_FIX,
};
const FINISH_AGAIN = 'Then `cx-git finish <dir> --repo <path>` again; never work around it. '
  + '`--force "<reason>"` only when the user said to open the pull request without that point (recorded, printed in it).';

export const NEXT = {
  finishLocal: 'The branch is committed and checked but not pushed (--no-push): no pull request is open and nothing merges here. '
    + 'Tell the user the branch (`branch`) and its head (`head`); pushing and merging are theirs.',
  finishOpened: 'The pull request is open, not merged. Checkpoint, tell the user the pull request link (`pr_url`), '
    + 'then merge with `cx-git merge <dir> --repo <path>` and follow its `next`; never run `gh pr merge` yourself.',
  merged: 'Merged and recorded: the topic is done. Report it to the user (after `cx-exec claim pr-merged <n>`). No retro now: the learning schedule writes it.',
  mergedRedGate: 'Merged, but the gate after the merge is red: the topic is reopened (status `in-progress`) and the user is notified; '
    + 'the merge of its next pull request finishes it, or `cx-exec postmerge <dir> --repo <path> --rerun` when the cause of the red gate was outside the topic. '
    + 'Tell the user (after `cx-exec claim pr-merged <n>`); never revert (a revert is the user\'s call). No retro now: the learning schedule writes it.',
  recorded: 'The record is in the branch: run the final gate now (step 3 of the close), then `cx-state converge <dir> --record`, `cx-git finish`, `cx-git merge`, each as its `next` says.',
  mergeMissing: `A point of the definition of done is missing (\`missing\` names it: gate, converge, a red check, the head of the pull request, `
    + `the evidence of the kind of work): fix that and ${MERGE_AGAIN}. `
    + `\`--force "<reason>"\` goes only together with \`--by user\`, and only when the user said to merge without that point.`,
  mergeHuman: `A step of the user is open, its id follows \`open:\` in the refusal (\`topic.human\` is the point, not the step): `
    + `ask the user and record the answer as in "Steps of the user" (\`cx-spec step <dir> <step> --by user\`), then ${MERGE_AGAIN}.`,
  waitUser: `The session is not in bypass mode, or this pull request is never merged without the user `
    + `(a release, \`merge: user\` in Conventions, golden shots with no review). `
    + `Ask the user with \`AskUserQuestion\` whether to merge PR <n> (headless or away: notify, checkpoint, stop); on yes ${MERGE_AGAIN} with \`--by user\`. `
    + `Never pass \`--by user\` before the user said yes.`,
  waitCheck: `The check still runs. Wait in ONE background Bash run (\`gh pr checks <n> --watch\`), end your turn, and ${MERGE_AGAIN} when it has ended.`,
  waitCheckBehind: `The branch was behind its base and is updated on the host: \`git pull --ff-only\` in the work dir, then \`node app/scripts/local-pr.mjs\` with the e2e specs of the gate `
    + `(it reuses the e2e when the files that came from the base are unrelated to the branch and its specs), or the final gate again (step 3 of the close). `
    + `Then wait in ONE background Bash run (\`gh pr checks <n> --watch\`), end your turn, and ${MERGE_AGAIN} when it has ended.`,
  waitConflict: `Merge \`origin/<base>\` into the work dir, resolve the conflict, run the final gate again, push, then ${MERGE_AGAIN}.`,
  waitMerge: `Another topic of the repo is merging: ${MERGE_AGAIN} later.`,
  stop: `The worker ran away (\`task.stopped\` is logged). ${STOP}`,
  stopLoop: `The worker is stuck in a loop (\`task.stopped\` is logged). ${STOP}`,
  gateRun: 'Run all `commands` in ONE background Bash run (`run_in_background: true`), chained with `&&`, '
    + 'each as `cx-exec run <dir> <first task id> --gate -- "<command>"` (cached passes are not rerun). '
    + 'Then end your turn; the completion notification is the answer. Never poll while it runs. '
    + 'The red output is the summary each run prints, with the log path. Green: continue to step 1. '
    + 'Red: run `cx-exec gate <dir> --tasks <id> <id> ... --failed <spec file>...` with the failing spec files named in the summary '
    + '(none named: reopen every task of `--tasks`) and follow its `next`.',
  gateNone: 'Nothing to gate: continue to step 1.',
  gateReopen: 'Reopen each task in `reopen`: `cx-exec status <dir> <task-id> pending` (other tasks stay done), '
    + 'then run it again as in step 3 with a fix prompt holding the failing output tail (at most 20 lines); '
    + 'same worker via `SendMessage` when it is still alive, else a new spawn. '
    + 'After its report and commit, run `cx-exec gate <dir> --tasks <id> <id> ...` again with the original group or phase task list, not only the reopened tasks.',
  failFirst: 'First failure: retry once on the next tier up: `pack <dir> <task-id> --tier <pack.tier.next>`, '
    + 'add the failure reasons (at most 5 lines) to the prompt, spawn again with the new `model` and `effort`; a failed batch is retried task by task. '
    + 'When `pack.tier.next` is null, handle it as a second failure: `cx-decide task.verdict`, act on the label, `cx-state resolve`, '
    + 'status blocked, ask the user, go on with other ready tasks.',
  failSecond: FAIL_SECOND,
};

const CONVERGE = 'Edit the spec to what shipped (at most 10 lines; ids and approvals stay): '
  + '`- R<n>.<m> changed: <what shipped>` below a requirement that shipped differently; '
  + '`- D<n> (exec <date>) <decision>` in `## Decisions` per exec decision. '
  + 'Deltas to `evidence/converge.md`; `lint-spec.mjs <dir>` must pass. '
  + 'L2+: the area entries of `record.draft` as is (`--docs \'{"draft":true}\'`) or edited in the work dir, then `cx-state converge <dir> --docs`; '
  + 'below L2 none. Then the final gate, '
  + 'then `--record \'{"changed":N,"decisions":M,"acceptance":[{"line":1,"evidence":"..."}]}\'`: one entry per Acceptance line.';

export const convergeNext = () => CONVERGE;

export function closeNext(designPaths) {
  const golden = designPaths ? ' Then review every changed golden once (`design.md` beside the skill, else the skill).' : '';
  return 'Close in this order, then stop. 1. `cx-state converge <dir>`, follow `next`. '
    + '2. The area entries (L2 and up: `record.draft` or yours), then `cx-state converge <dir> --docs`. '
    + '3. The final gate: with evidence keys, step 4b for all tasks; else the full tests in the work dir (a failure goes to a worker).'
    + `${golden} 4. \`cx-state converge <dir> --record\`. 5. \`cx-git finish <dir> --repo <path>\`, follow \`next\`. `
    + `6. \`cx-git merge <dir> --repo <path>\`, follow \`next\`; never \`gh pr merge\`. A topic with a branch is done at the merge.`;
}

const TRIAGE_LABEL = 'Label: yes on any of `touches_auth`, `changes_public_api`, `outside_task_scope`, `new_logic_without_test` means `full`; all no means `quick`.';
const TRIAGE_ROUND = {
  shadow: '`mode: shadow` (default): the answer is only logged and the review always runs in full (round `full`).',
  on: '`mode: on`: round = the `label` (`quick` or `full`; no settled label means `full`).',
};
const TRIAGE_REVIEW = 'Spawn `cx:cx-reviewer` (`model: sonnet`, `effort: medium` unless the plan says otherwise; '
  + 'pass work dir, diff range, task id, covered requirement text, and `round: <quick|full>`); '
  + 'a `quick` round is one pass for high and medium findings. After the review, `cx-state resolve <decision id> <round actually run>`.';

export const reviewTriageNext = (mode) => `${TRIAGE_LABEL} ${mode === 'on' ? TRIAGE_ROUND.on : TRIAGE_ROUND.shadow} ${TRIAGE_REVIEW}`;

const WAIT = 'End your turn. With `compact_due: true` the CX mod compacts between turns and `handoff.md` is re-injected; '
  + 'otherwise the cache is still warm when the report arrives. '
  + 'Never compact by hand: `wait` already sets `compact_due` only when the cache would go cold anyway, so a manual compact throws away a warm cache.';

export const waitNext = () => WAIT;

const CTX = {
  compact: '`suggest: compact`: `handoff.md`, written by `cx-exec done`, is the handoff; '
    + 'go through step 3b only when a worker is still running and no other task is ready or inline '
    + '(`wait` sets `compact_due` when it applies and the CX mod compacts between turns); '
    + 'otherwise step 1 (nothing sets `compact_due` without a wait). Never type `/compact`.',
  other: '`fold` or `none`: step 1. Never type `/compact`.',
};

export const ctxNext = (suggest) => (suggest === 'compact' ? CTX.compact : CTX.other);

export function finishRefusedNext(ids) {
  return [...ids.map((id) => FINISH_FIX[id]).filter(Boolean), FINISH_AGAIN].join(' ');
}

export function mergeRefusedNext(ids) {
  const human = ids.includes('topic.human');
  const other = ids.some((id) => id !== 'topic.human');
  return [ids.includes('topic.record') && RECORD_FIX, other && NEXT.mergeMissing, human && NEXT.mergeHuman].filter(Boolean).join(' ');
}

export function nextTexts() {
  return [...Object.values(NEXT), CONVERGE, ...Object.keys(FINISH_FIX).map((id) => finishRefusedNext([id])),
    reviewTriageNext('shadow'), reviewTriageNext('on'), WAIT, CTX.compact, CTX.other];
}
