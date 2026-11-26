---
name: status
description: Use when the user runs /cx:status or asks what specs exist, what is in progress, what is next or what is blocked in the current project.
---

# Spec status

## Steps
1. Run:
   `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" status`
   Optional `--project <name|path>`; default is the project resolved for this session (`cx-project current`).
   If no project resolves (`no project resolved`), run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" status --all` instead: lists specs of every project, each row has the project name in `workspace`. Show a project column.
2. JSON: `{ workspace, specs: [{ id, level, status, next, blocked: [..], last_event, dir }] }` (`workspace` = the project).
   - `next` = first task not done, blocked, deferred or abandoned whose `depends` are all done.
   - `blocked` = task ids whose ticket status starts with `blocked`.
   - `last_event` = time of the last `ledger.jsonl` line (null when none).
3. Show a short table in `CX_USER_LANG`: id, level, status, next, blockers, last activity. Open specs first (status not `done`/`abandoned`), newest first. Skip finished specs unless the user asks for all.
4. If a spec has blockers, name each blocked task and the reason from the `status:` line of its ticket file `<dir>/tickets/<task-id>.md` (read that line only).
5. Spikes come in `spikes: [{ id, status, next, last_event, dir }]` (`next` = `spec`, `drop` or null while open), never in `specs`. Show them in one line after the table: `Spikes: <id> (<status>, next <next>)`, comma separated; omit the line when there are none.
6. End with one suggestion: `/cx:resume <id>` for the most recently active open spec.

## Rules
- Read-only. Do not edit files.
- Do not open spec bodies; the script reads the frontmatter of `topic.md` and of the tickets.
- No specs found: say the project has none and suggest `/cx:spec`.
