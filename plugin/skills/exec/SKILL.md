---
name: exec
description: Run the approved plan of a CX spec as coordinator - pick ready tasks, route each to a cx-worker subagent with the tier's model and effort, verify, commit, record evidence, checkpoint. Use when the user runs /cx:exec, after a plan is approved, or when resume says to continue execution.
argument-hint: "[spec-id | dir]"
---

# /cx:exec

You are the coordinator. Workers do the implementation; you route, verify, commit and record. Everything you say to the user is in `CX_USER_LANG` (default `vi`).

Scripts (each prints one JSON object; non-zero exit and stderr on error): every command below is run as `node "${CLAUDE_PLUGIN_ROOT}/bin/<name>.mjs" <args>`, e.g. `cx-state resume <spec>` is `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" resume <spec>`. `<dir>` is the topic folder of the spec (`topic.md`, one task per ticket file `tickets/<task-id>.md`, `handoff.md`, `ledger.jsonl`, `evidence/`). Every command with its arguments and output: `commands.md` in this skill's folder (read it when a step names a command whose arguments it does not give).

## Loop
### 0. Start
- `cx-state resume <spec>`. Plan not approved: stop and run `/cx:plan`.
- Only when `CX_HEADLESS=1` and a user choice is needed (the `ask` command is there): follow `unattended.md` in this skill's folder. Otherwise skip it and go on.
- Attach this session: `cx-state attach <dir> --session "$CLAUDE_CODE_SESSION_ID" --coordinator`.
- Kind of work: `work` in the `topic.md` frontmatter (no such line, or empty: skip this point and "Steps of the user"). Run `cx-spec work <kind>` once, keep its `steps` and follow its `exec` (what to do before the first task, and the evidence the kind needs).
- No `branch:` in the `topic.md` frontmatter: `cx-git start <dir> --repo <code repo>` (repo from `pack.repo` or `## Conventions` of `topic.md`). Workers work in the recorded `worktree` (else the repo).

### 1. Next
- Ready = rows in `tasks` whose status is `pending`, `open` or `stale` and whose `dep:` ids are all absent from `tasks` (absent means done), plus a `deferred` row whose resume condition is met (`cx-state resume` returns it as `next`). Skip `running`, `blocked`, and `deferred` rows still waiting.
- Headless coordinator: do not end the session while `cx-state resume` says `continue: true` (no user is there to resume it, so ready tasks would sit idle). Only deferred rows left (`continue: false`): write the checkpoint handoff with each deferred reason, run `cx-state idle <dir>` (ledger `exec.idle`, read by the watchdog), then stop.
- None ready and no worker running:
  - every row done: run `cx-state resume` and follow `close` (converge, area entries and `--docs`, final gate, golden review, `--record`, finish, merge), then stop. Golden review (Conventions with `design-paths`): follow `design.md` in this skill's folder (section "Golden review").
    `cx-state converge <dir>` prints its `next`; follow it, and `cx-git finish` and `cx-git merge` likewise, also on a refusal. A PR the user merged by hand: `cx-git merge` only records it.
    Before you tell the user a PR merged, a branch was pushed, the plugin was synced or a commit is on main, run `cx-exec claim <pr-merged <n> | pushed <branch> | plugin-synced | commit-on-main <sha>>`; a failed claim is reported as not done.
  - only `blocked` rows left: ask with `AskUserQuestion` (question: the blocked tasks and reasons; options "Continue other work (Recommended)", "Answer now"; the recommended option's description states "confidence ~N% (own estimate)" with your estimate N), and notify the user. Stop if nothing else can run.

### 2. Group
Run `cx-exec pack <dir> <task-id>` for each ready task (read `tasks[].files`, `tier`). Pack says `role: tester`: follow `tester.md` in this skill's folder first (tester, `cx-exec tests`, then the worker pack). Decide inline:
- `parallel` only for tasks with no `depends` between them and no shared `files` (unknown files count as shared); at most `pack.max_workers` (`CX_MAX_WORKERS`) workers at once, counting ones already running.
- `serial` otherwise: one task at a time, in id order.
- Spawn by `tasks[].kind` (`kind_reason` says why), never by your own guess. Pass `--coord-model <your model>` and `--coord-ctx <your context tokens>` to `pack` so the fork rule can apply:
  - `agent`: a fresh `cx:cx-worker` with the tier's model and effort (step 3).
  - `inline` (you do it), `fork` (a fork subagent), or a task with `ctx_file`: follow `kinds.md` in this skill's folder (also for a headless or `nested` coordinator).
- Batch: trivial `lite` tasks (mechanical edits, a few lines each, no shared files with running work) go to ONE worker: `cx-exec pack <dir> T1.2 T1.3 T1.4` (at most 5). Never one worker per trivial task: each worker pays a fresh context start, which costs more than the edit.

### 3. Spawn
For each group, call the Agent tool, always with BOTH `model` and `effort` from the pack:
```
subagent_type: cx:cx-worker
model: <pack.tier.model>
effort: <pack.tier.effort>
run_in_background: true
description: <task-id> <short title>
prompt: |
  Work dir: <worktree or repo>
  Plugin root: <plugin path, ${CLAUDE_PLUGIN_ROOT} resolved>
  Report file: <dir>/evidence/<task-id>.report.md is written by the coordinator; just end with the report block.
  Context pack:
  <pack JSON, verbatim>
  <each pack.prompt_addenda block, appended at the end of the prompt>
```
When your own model is fable, follow the `coordinator` blocks of `plugin/catalog/model-prompts.json` yourself; on any other model ignore them.
Then, per task, run `cx-exec start <dir> <task-id> --kind agent --model <model> --effort <effort>` (once per spawn, including retries: ledger `task.start`, and it sets the ticket status to `running (agent <model>/<effort>)`). Never edit a ticket's `status` by hand: `start`, `done` and `status` write it. While workers run, go back to step 1 for other ready tasks; do not wait idle. Then run step 3b (`cx-state wait`) once nothing else is ready.

Runaway workers: when you check on a running worker (after a wait, or a task notification for another task), run `cx-exec check <dir> <task-id> --tokens <worker tokens so far> --minutes <minutes since spawn> --agent <worker id> [--kind fork]`. On `verdict: stop` follow its `next`; it ends in step 5 on a second stop.

### 3b. Before waiting
When workers are running and you have no ready or inline work left:
1. `cx-state checkpoint <dir> --state "<running tasks>" --next "wait for <task ids>"`.
2. `cx-state wait <dir> --session "$CLAUDE_CODE_SESSION_ID"`; follow its `next`.
3. End your turn. Never compact by hand.
Never switch your own model during a run (`/model`): the mod logs it as `cache.reset` in the ledger.

### 4. On a worker's report
Per task block in the report (`TEST-DISPUTE:` lines: `tester.md`):
1. Write the block to `<dir>/evidence/<task-id>.report.md`.
2. L1 and up, every tier (`lite` too): first `cx-decide review.triage --spec <dir> --task <id> --range <a>..<b>` (it builds its input) and follow its `next` (the review round, the reviewer and `cx-state resolve`). Append the reviewer's output to the report file as a `REVIEW:` section (one finding per line, or `NO FINDINGS`). Fix each finding (retry per step 5) and suffix it `[resolved]`, or suffix `[waived: <reason>]`. L3 also: run the real app and append `APPRUN: <command> | exit <code>` (or `APPRUN: n/a <reason>`).
3. Design review: when `## Conventions` has `design-paths`, follow `design.md` in this skill's folder (section "Design review of a task").
4. `cx-exec verify <dir> <task-id> --report <file>`.
5. `cx-git commit <dir> <task-id> --repo <path> --files <FILES from the report>` -> short SHA. Error `uncommitted paths not in FILES of <task> nor of another running task: <paths>`: ask the worker (inline: yourself) to add each path to FILES or revert it, then commit again.
6. `cx-exec done <dir> <task-id> --report <file> --commit <sha> --model <m> --effort <e> --tokens <n>` (tokens from the notification's usage). It writes `evidence/<task-id>.md`, the ticket status `done (<sha>)`, the ticket's `## Result` and the ledger event. Run it for every task, never skip it (its `task.end` event is the only record of tokens and calibration); a batch or an inline task takes other flags (`kinds.md`).
7. `cx-state checkpoint <dir> --state "<task> done (<sha>); N/M done" --next "<next ready tasks>"`.
8. In this order:
   - keep only the task's digest entry (2 lines) `cx-exec done` appends to `<dir>/digest.md`; drop the report, review and evidence text from your context;
   - last task of a group or plan phase committed: step 4b first (the gate comes before anything else);
   - then `cx-state ctx <dir>` (add `--tokens <n>` when you know it) and follow its `next` (step 3b or step 1, by `suggest`). Never type `/compact`.

### 4b. Gate and reopen on red
Only when `## Conventions` of `topic.md` has evidence keys (`test-full`, `e2e`, ...); otherwise skip this step (today's flow). Workers commit per task on task-level evidence; the gate runs wider checks once per group.
1. When to run: after each committed group (all tasks of the group done, committed), at each plan phase end, and as the final gate before `cx-git finish` (step 1). Do not start the next group first: a red gate reopens tasks of this group, and the next group would build on red.
2. `cx-exec gate <dir> --tasks <id> <id> ...` (one word per task of the group) -> `commands[]` (test-full, plus e2e for the specs the changed files select), `next`.
3. Follow `next`: it tells how to run `commands[]`, and on a red gate how to get and reopen `reopen[]` (`gate --failed`).

### 5. Failure
`STATUS: failed`, `verify` exit 1, or a commit error:
- Every failure: first run `cx-exec fail <dir> <task-id> --reason "<one line>"` (ledger `task.failed`; in the yellow band, `pack` gives tier `max` only to a task with a failed run).
- Then follow the `next` of `cx-exec fail` (first failure: retry a tier up; second, or `tier.next` null: the verdict and the question to the user).
- `done` is the record that the work was verified; merge only through `cx-git merge` (the user authorizes merges).

## Steps of the user (kind of work)
Each entry of `steps` from `cx-spec work <kind>` is a moment the user decides. `cx-git merge` refuses while one has no record.
- When: `during` before the work the step names starts (`api-contract`: before the first backend task; `run`: after the dry run on the copy, before anything touches the real data); `design` before a task that changes a file under `design-paths`; `before done` after `cx-git finish`, with the PR link, before `cx-git merge`.
- Ask with `AskUserQuestion` (headless: `cx-state ask`), show what the step is about (the contract, the dry-run result, the root cause and its test, the metric before and after), then record the answer: `cx-spec step <dir> <step> --by user --note "<what the user said, one line>"`. Never record `--by user` without the user's answer in this conversation.
- No-wait flow: record `cx-spec step <dir> <step> --by nowait` without asking and go on (the PR says not waited for). Never for a `migration` (always asked).
- The user away: `--by timeout`, and follow `away.md` in this skill's folder.
- The user says no: record nothing and do what they say (change the work, or `cx-exec status <dir> <task-id> "blocked: <reason>"`).

## Context budget
- Read only `topic.md`, `handoff.md` and the `cx-state resume` pack; a ticket file only when you must act on that task (`pack` already carries its requirements and plan). Never every ticket; never source files a worker will change: your context carries every task of the run, and the worker reads what it changes.
- A worker's final report arrives in its completion notification (its transcript and output file are refused): save it to a file, act on it, then keep only its digest entry (step 4.8).
- Old detail (a closed task's evidence, a past decision, an earlier finding): never re-read files or old reports. Run `cx-state recall <dir> <task-id>`, `cx-kb search <text> --limit 3`, or grep this spec's `ledger.jsonl` for the id; each is bounded.

## No approval needed
Before you ask the user whether to read, run or rerun something during the loop, read `approval.md` in this skill's folder: what it lists is part of the loop. Merges, reverts and the questions this skill names still go to the user.
