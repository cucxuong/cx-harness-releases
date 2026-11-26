---
name: plan
description: Write or update the task plan (tier, evidence and plan of every ticket) for an approved CX spec, or for an L1 request, and get it approved. Use after a spec is approved, when the cx intake routes a prompt as L1-plan, when the user runs /cx:plan, or when tasks were marked stale by a spec change.
argument-hint: "[spec-id | slug] [--level L1]"
---

# /cx:plan

Plan every ticket of a topic folder and get the plan approved. A ticket (`tickets/T<n>.md`) is one task: its frontmatter is the task row, its `## Plan` is the task detail. Plan text is English; everything you say to the user, including the approval question, is in `CX_USER_LANG` (the `lang` field of `cx-spec summary`; default `vi`).

Scripts (each prints one JSON object; non-zero exit and stderr on error). `<dir>` may also be a spec id:
```
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" new <slug> --level L1 --work <kind> --session "${CLAUDE_SESSION_ID}"
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" work <kind>                    # the order of the work, the evidence and the steps of the user of a kind
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" ticket <dir> --title "<title>"   # L1 only: adds tickets/T<n>.md
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" summary <dir> --what plan       # -> { lines, text, lang }
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" approve <dir> --what plan --by user|timeout|nowait
node "${CLAUDE_PLUGIN_ROOT}/bin/lint-spec.mjs" <dir> --plan                   # -> { ok, errors }; --plan also checks every ticket's plan
```

## 1. Find the spec
- Argument given: use that spec id or dir.
- Else the spec approved earlier in this conversation.
- Else run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" status` and take the spec with status `approved`; if several, ask which one.
- L1 request with no spec: run `cx-spec new <slug> --level L1 --work <kind>` (the kind of work the request is, picked as in `/cx:spec` step 1, with its `cx-decide spec.work` call), write only `## Goal` in `topic.md`, add one ticket per task with `cx-spec ticket --title "<t>" --req "<text>"` (repeat `--req`, or `--reqs-file <path>`; it writes the `- R<n>.<m>` requirements under `## Requirements`; a few lines, no interview), then continue here.
- L2/L3 spec still `draft`: stop and run `/cx:spec` first (`cx-spec` refuses to approve such a plan).

## 2. Read only what you need
`topic.md`, then only the ticket files you are planning. Read code only to name files and pick tiers.

## 3. Fill the frontmatter of each ticket
The tickets and their requirements were written by `/cx:spec`. Do not add, remove or move requirements here; a ticket too large for one worker run is cut in `/cx:spec` ("Changing an approved spec"). Per ticket file:
```
---
id: T1
title: <imperative, one line>
status: pending
tier: std
tdd: yes
ctx: pack
budget: 60000
depends:
evidence: unit tests
---
```
- `id` and `status`: never edit. IDs are stable; the status stays `pending` until `cx-exec start` (the scripts write every later status).
- `tier`: step 4.
- `tdd`: `yes|no`. Run `cx-decide plan.tdd --input <json> --spec <dir> --task <ID>` with the task text and write the returned label (shadow mode: the answer is logged and still used here).
- `tester`: L2+ topics only, every ticket: `yes` (a separate tester writes its tests before the worker) or `tester: none <reason>`. None fits documents only, configuration only, skill or agent text whose evidence is an eval, a live check. L1: leave it out.
- `ctx`: `pack|coordinator`. Run `cx-decide task.context --input <json> --spec <dir> --task <ID>`; label `yes` (needs session facts) -> `coordinator`, `no` -> `pack`.
- `budget`: expected tokens for the task's tier and kind (`agent`): run `node "${CLAUDE_PLUGIN_ROOT}/lib/capacity.mjs" budget <tier> agent` and write `tokens`. It uses ledger history, else the tier median or a default.
- Lint requires `tdd`, `ctx` and `budget` when the `created` date in the `topic.md` frontmatter is 2026-10-30 or later; older topics are not checked.
- `depends`: ticket IDs separated by spaces; empty when none. Prefer independent tickets so they can run in parallel.
- `evidence`: `unit tests`, `test run`, `eval`, `hook tests`, `manual check`, `report`.
- Kind of work: read `work` in the `topic.md` frontmatter (no such line: skip this point; an empty one: `cx-spec set-work <dir> <kind>` first) and run `cx-spec work <kind>`. Set `depends` and `## Order` so the tickets run in its `order`. `bugfix`: the ticket that reproduces the bug has `tdd: yes` whatever `plan.tdd` returns (the lint asks for one). `refactor`: `## Order` starts with "full tests green before the first change". `migration`: one ticket writes `evidence/reconcile.md`, and no ticket touches the real data before the user ordered the run. `optimize`: one ticket writes `evidence/measure.md` with the metric before and after.
- In `topic.md` fill `## Conventions` (repo, branch, test command, commit format) and `## Order` in a few lines. Write the repo as ``Code repo `<absolute path>` `` (backticks keep paths with spaces parseable; lint-spec errors when no absolute repo path is found and the frontmatter has no `repo`, `code_repo` or `worktree`).
- Design keys: when a folder of the spec has a design brief (`DESIGN.md` at its root or one folder down, or `app/ds/DESIGN.md`; several: the root one, else ask in one line), also write `design-brief` (that path), `design-gate` (command), `design-shots` (command with `{views}` and `{out}`) and `design-paths` (globs of the UI and design source) in `## Conventions`; optional `design-sync` and `design-gallery` (procedure paths) only when the project names them. Keep every `design-*` key already there. Commands come only from that project's `package.json` scripts (e.g. `npm --prefix app run design:gate`); a command with no script: leave its key out and say so in one Conventions line, never invent one. No brief: no design keys.

## 4. Tier per task (`route.tier`)
Run `cx-decide route.tier --input <json> --spec <dir> --task <ID>` with the task text (`--spec/--task` link the decision so `cx-exec done` resolves it with the actual outcome, R1.4). It asks the Nouls (`mechanical_edit`, `cross_file_reasoning`, `security_sensitive` and the rest in `decide-points.json`) and returns a tier label. The labels mean:
- `lite`: mechanical edit or lookup; Haiku, low effort.
- `std`: normal implementation task; Sonnet, medium effort.
- `deep`: hard design, security or cross-file reasoning; Opus, high effort.
- `max`: hardest problems where a wrong answer is costly; Opus, xhigh effort.
Pick the cheapest tier that will get the task right.

## 5. Task details
Write the plan of each ticket under its `## Plan` heading:
```
## Plan
- files: expected paths
- context: facts the worker needs
- steps: what to do, in order
- done when: the check that proves it
- out of scope: optional
- interface: (`tester: yes` only) public signatures, commands, contracts the tests call
- tests: (`tester: yes` only) test file paths, new files where the project allows
```
Each ticket must stand alone: the worker gets its requirements and plan through the pack and reads no other ticket and not `topic.md`. `context` holds facts not derivable from one grep: which function to call, which decision applies, where the pattern lives. It does not hold file contents the worker can read itself. Lint requires `files`, `context`, `steps` and `done when` in every plan when the topic `created` is 2026-11-02 or later; older topics are not checked.
Leave `## Result` empty: `cx-exec done` writes it.

## 6. Stale tasks after a spec change
When `cx-state impact` marked tickets `stale`: rewrite only their frontmatter fields and `## Plan`, keep their IDs, then set each back with `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-exec.mjs" status <dir> <ID> pending`. Leave every other ticket unchanged. Plan the tickets that are new.

## 7. Lint
Run `lint-spec <dir> --plan`. Fix every error and run it again until `ok: true`.

## 8. Approval
- No-wait flow (the intake said the user said not to wait): `cx-spec approve <dir> --what plan --by nowait`, tell the user in one line, go to step 9.
- The user is away (see "Away"): `cx-spec approve <dir> --what plan --by timeout`, go to step 9.
- Otherwise run `cx-spec summary <dir> --what plan` and ask with `AskUserQuestion`:
  - question: the summary `text` in `CX_USER_LANG` (at most 10 lines), then "Approve this plan? Recommended: approve.";
  - options in this order: "Approve (Recommended)", "Change something"; the recommended option's description states "confidence ~N% (own estimate)" with your estimate N.
- Approve: `cx-spec approve <dir> --what plan --by user`.
- A `migration` plan is approved only by the user: ask also in the no-wait flow and while away (`cx-spec` refuses both, and tells the user once). With no answer leave it unapproved, tell the user it waits for them, and stop.
- Change: apply it, lint, ask again.
- The question timed out (the user may be away): the user is away (see "Away"). Tell the user in one line that the plan was approved on timeout and can still be changed.

## 9. Next
- Rewrite `handoff.md`: State (plan approved, N tasks), Next (first open task with no open dependency), Open with user.
- Continue with execution of the first open task (`/cx:exec` when available).
- Before telling the user the plan was pushed or a commit is on main, run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-exec.mjs" claim pushed <branch>` (or `commit-on-main <sha>`); a failed claim is reported as not done.

## Away
The user is away when a question came back unanswered (the question tool says the user may be away) or a cx hook denied it ("The user is away ..." or "The user said not to wait ...").
- Unanswered: run `cx-state away on --session "${CLAUDE_SESSION_ID}"` once; the cx hooks then deny further questions and permission requests until the user writes again. Denied by a hook: the state is set already.
- Do not ask again and do not stop to wait. Take the recommended option of each question, record approvals and steps `--by timeout` (`--by nowait` when the hook said the user said not to wait), and go on to the goal of the topic.
- A `migration` topic and the deletion of data wait for the user's own word: leave them, and go on with what does not depend on them.
- At the end, list for the user in `CX_USER_LANG` what was decided without them, and what was skipped (each `away.denied` line of the topic ledger).
