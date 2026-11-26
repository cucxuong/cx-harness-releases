# No approval needed (cx:exec)

Read before you ask the user whether to read, run or rerun something during the loop.

Do these without asking the user; they are part of the loop:
- reading the files "Context budget" of SKILL.md names, worker reports and the spec's `evidence/` files;
- rerunning a command that is safe to repeat (`cx-state resume`, `pack`, `verify`, `gate`, `checkpoint`, `lint-spec`: they read state or rewrite the same output);
- running a task's evidence or gate command again through `cx-exec run` (a cached pass is not rerun);
- one rerun of a test or gate command whose output shows a timeout (not an assertion failure) before you reopen a task.
Merges, reverts and the questions this skill names (blocked tasks, headless `ask`) still go to the user as written.
