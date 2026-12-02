---
name: resume
description: Use when the user runs /cx:resume, says "continue", "resume" or "tiep tuc", or opens a new session on a half-done spec. Loads the compact resume pack from files only, then continues with the next open task.
---

# Resume a spec

Files are the only state. Never rely on earlier chat.

## Steps
1. Load the pack. With a spec id or folder from the user:
   `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" resume <spec-id|dir>`
   With none, omit the argument: it picks the latest spec not `done`/`abandoned` in the current project. Add `--project <name>` to override.
2. The JSON holds: `frontmatter` (of `topic.md`), `done` (count), `next` (next open task id), `tasks` (rows not done: `id tier [status] dep:.. title`), `handoff` (State / Next / Open with user), `ledger` (recent events). Output stays under 4000 characters; rows may be cut with a `+N more` line.
   Then attach this session to the spec: `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" attach <dir> --session "$CLAUDE_CODE_SESSION_ID"`.
3. Report to the user in `CX_USER_LANG`, at most 5 lines: spec id and status, what is done, the next task, open questions from `Open with user`.
4. If `Open with user` lists a question that blocks the next task, ask it (AskUserQuestion, recommended option first; its description states "confidence ~N% (own estimate)" with your estimate N) before working. The user is away (see "Away"): take the recommended option, note it in `handoff.md`, and go on.
5. Read ONLY what the next task needs: its ticket file `tickets/<task-id>.md` (requirements and plan) and the files it lists. Do not load the other tickets.
6. Continue with `next` (a deferred task whose resume condition is met is `next`; `continue` is true while `next` is set). If `next` is null: all tasks are done, blocked or deferred. Say so and list the blocked ones.
   Headless coordinator (`CX_HEADLESS=1`): do not stop while `continue` is true. When it is false with deferred tasks left, write the checkpoint handoff with each deferred reason, run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" idle <dir>` (appends ledger `exec.idle` for the watchdog), then stop.
   Every row done: close as in skill `exec` step 1 "every row done": `cx-state converge <dir>`, the spec edit (`- R<n>.<m> changed:` lines in the ticket files, `- D<n> (exec <date>)` decisions in `topic.md`, deltas to `evidence/converge.md`, lint), the area entries in `docs/areas/` and `cx-state converge <dir> --docs`, the final gate, `cx-state converge <dir> --record` with the counts and one evidence text per Acceptance line, then `cx-git finish` and `cx-git merge` with its waits as in skill `exec` (the topic is done at its merge; never `gh pr merge` yourself). No retro now: the learning schedule writes it.

## While working
- The scripts write each ticket's `status`, never edit it by hand: `cx-exec start` (running), `cx-exec done` (done; it needs the report and writes `evidence/<task>.md` and the ticket's `## Result`), `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-exec.mjs" status <dir> <task-id> <pending|blocked: <reason>|deferred until <ISO time>|skipped|abandoned>` for the rest.
- `cx-exec done` and `cx-state wait` rewrite `handoff.md` from the tickets; write no checkpoint at a task end. Only a question for the user needs one:
  `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" checkpoint <spec-dir> --state "<what is true now>" --next "<next steps>" --open "<questions for user>"`

## Rules
- Before telling the user a PR merged, a branch was pushed, the plugin was synced or a commit is on main, run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-exec.mjs" claim <pr-merged <n> | pushed <branch> | plugin-synced | commit-on-main <sha>>`; a failed claim is reported as not done.
- Task `blocked: ...` rows are skipped for `next`; mention them.
- Task rows with unmet `depends` are not next, even when open.
- A spec edited since approval: run `cx-state impact` first (see skill `spec`).

## Away
The user is away when a question came back unanswered (the question tool says the user may be away) or a cx hook denied it ("The user is away ..." or "The user said not to wait ...").
- Unanswered: run `cx-state away on --session "$CLAUDE_CODE_SESSION_ID"` once; the cx hooks then deny further questions and permission requests until the user writes again. Denied by a hook: the state is set already.
- Do not ask again and do not stop to wait. Take the recommended option of each question, record approvals and steps `--by timeout` (`--by nowait` when the hook said the user said not to wait), and go on to the goal of the topic.
- A `migration` topic and the deletion of data wait for the user's own word: leave them, and go on with what does not depend on them.
- At the end, list for the user in `CX_USER_LANG` what was decided without them, and what was skipped (each `away.denied` line of the topic ledger).
