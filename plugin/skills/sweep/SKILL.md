---
name: sweep
description: Use when the user runs /cx:sweep or asks to find outdated memory, knowledge, docs, blocked tasks, finished topics or leftover worktrees (a stale-context sweep). Reports first, changes nothing until the user approves lines.
---

# Stale-context sweep

A sweep deletes data, so it reports first. Nothing changes before the user approved the report: also in the no-wait flow, also while the user is away. With no answer: change nothing, say the report waits, stop.

## Steps
1. Scan (read-only):
   `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-sweep.mjs" scan` (optional `--cwd <repo>`, `--project <name>`).
   JSON: `{ memory: { dir, files[], index[] }, knowledge[], docs[], blocked[], unarchived[], worktrees[], todos, skipped[] }`. A list named in `skipped` could not be built: tell the user, do not guess it.
2. Verify the claims. Spawn `cx:cx-sweep-verifier` (Agent tool, model sonnet, effort medium, foreground) once for: every file of `memory.files` (path = `memory.dir` + `file`), every `docs[].path`, every `blocked[]` reason. More than 40 claim files: two agents, each with half. The spawn prompt holds only:
   - the claim sources: file paths and the blocked reasons (topic, ticket, reason);
   - the places of the current state: the repo path, the data folder, today's date;
   - the report format: one line per claim file `<file> | <VERDICT> | <evidence> | <action>`.
   Never pass on your own guess of what is outdated, not even as a hint or an order of files. The verifier decides alone.
3. Build the report in `CX_USER_LANG`, grouped by action. Each line gives its evidence.
   - delete: verifier lines `OUTDATED` with `delete`; `knowledge[]` rows whose `action` is `delete` (straight from the scan).
   - update: `knowledge[]` rows whose `action` is `update` (straight from the scan); `PARTLY` and `OUTDATED` with `update`; index lines of `memory.index` with `long: true`.
   - archive: `unarchived[]` rows (straight from the scan).
   - remove worktree: `worktrees[]` with `merged: true` and `cleanable: true`.
   - owner decides: `CONFLICT` and `UNPROVEN` lines; `worktrees[]` with `merged: false` or `cleanable: false` (never under remove worktree); `blocked[]` rows with days blocked: reason still holds, or verifier `OUTDATED` ("blocked reason no longer holds", with the evidence; no command here unblocks a ticket, so never unblock it yourself).
   `CURRENT` lines are counted, not listed. Show `todos.count` as one line.
4. Ask with AskUserQuestion which lines to apply (all of a group, single lines, none). In the no-wait flow or with the user away, do not ask and do not apply: print the report, say it waits for approval, stop.
5. Apply only approved lines. Allowed:
   - Edit, Write and delete on memory files, with the matching line of `MEMORY.md` changed or removed in the same step;
   - `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" derot --cwd <repo>` (makes a backup, prints `backups`; tell the user where);
   - `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" archive <id>`;
   - `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" cleanup <topic dir> --merged`.
   Nothing else: no schedule, no hook, no other deletion. `UNPROVEN` and `CONFLICT` lines are applied only when the user names them.
   Approved docs lines: never edit a doc file here. After the other approved lines are applied, put them in one L1 topic of kind `refactor` (through `/cx:plan`). Leave out each doc file that the branch of a running topic deletes or edits (`git diff --name-status <base>...<branch>` for each worktree of the scan with `merged: false`); name those files to the user with the topic that owns them. Step 7 names the docs lines as waiting for that topic.
6. After each `cx-state cleanup`, read `worktree_removed` and `branch_removed` from its output. Tell the user every worktree or branch that stayed (`false`, with `branch_error` when present).
7. End with what changed and what waits.

## Rules
- The verifier is read-only; you apply, never the verifier.
- Report lines come from the scan and the verifier, not from memory of the conversation.
