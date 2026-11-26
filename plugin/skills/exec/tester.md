# Tester first (cx:exec)

Read when `cx-exec pack <dir> <task-id>` returns `role: tester` (the ticket has `tester: yes`, the topic is L2 or L3, and it has no tester record yet). A tester pack is for one task alone, never a batch. The tester writes the failing tests; the worker then writes the code and cannot change those tests.

## Steps
1. Spawn `cx:cx-tester` like a worker (SKILL.md step 3): `model` and `effort` from `pack.tier`, `run_in_background: true`, description `<task-id> tests`, and the same prompt (Work dir, Plugin root, Report file `<dir>/evidence/<task-id>.tester-report.md`, Context pack verbatim).
2. `cx-exec start <dir> <task-id> --kind agent --role tester --model <model> --effort <effort>` (once per spawn). Wait as for a worker (step 3b). Its token count comes from the notification.
3. On its report: write the block to `<dir>/evidence/<task-id>.tester-report.md`, then `cx-exec tests <dir> <task-id> --report <file> --model <m> --effort <e> --tokens <n>`. It checks `TESTS` exist, `EVIDENCE-RED` was run through `cx-exec run`, and records the test files with their hashes (the lock) in the ledger and in `evidence/<task-id>.tester.md`. Exit 1 lists the reasons: send them to the tester (SendMessage to the same agent, else a fresh tester with the pack and the reasons) and run `tests` again on its new report. `STATUS: blocked`: treat it like a failed worker (step 5).
4. `cx-exec pack <dir> <task-id>` again: it is now the worker pack (`kind` and tier as usual) with the lock addendum. Spawn the worker (step 3) and `cx-exec start` it as usual. `cx-git commit` refuses a changed locked test file. Commit the tests with the worker's task.

## TEST-DISPUTE
A worker report with `STATUS: blocked` and lines `TEST-DISPUTE: <path> <why>`:
1. Send the lines to the tester (SendMessage to the same agent, else a fresh `cx:cx-tester` with the pack and the dispute). It fixes a wrong test or keeps a right one and ends with a report block.
2. Tests changed: save the new report, then `cx-exec tests <dir> <task-id> --report <file> --amend "<reason>"`. Tests kept: `cx-exec tests <dir> <task-id> --keep "<reason>"`.
3. `cx-exec pack <dir> <task-id>`, then spawn a new worker with that pack.
