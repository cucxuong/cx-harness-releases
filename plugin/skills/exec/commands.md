# Commands (cx:exec)

Read when a step of SKILL.md names a command whose arguments or output you need. Each script is run as
`node "<plugin root>/bin/<name>.mjs" <args>` (the plugin root is the path in the script line of SKILL.md, where
`${CLAUDE_PLUGIN_ROOT}` is expanded); the list gives `<name>.mjs <args>` only. Each prints one JSON object; non-zero exit
and stderr on error.
```
cx-state.mjs resume <spec-id|dir>          # next, tasks, handoff
cx-state.mjs attach <dir> --session "$CLAUDE_CODE_SESSION_ID" --coordinator   # so the autopilot driver and re-inject hooks follow the spec
cx-exec.mjs pack <dir> <task-id> [<task-id>...] [--tier <name>] [--band green|yellow|red]   # band default: live quota band
cx-exec.mjs start <dir> <task-id> --kind agent|fork|inline [--model <m> --effort <e>] [--coord-ctx <tokens>]
cx-exec.mjs start <dir> <task-id> --kind agent|fork --role tester --model <m> --effort <e>   # the tester round of a tester: yes ticket (pack says role: tester)
cx-exec.mjs tests <dir> <task-id> --report <file> [--model <m> --effort <e> --tokens <n>] [--amend "<reason>" | --keep "<reason>"]   # records and locks the tester's test files; --amend replaces them, --keep logs a dispute kept
cx-exec.mjs check <dir> <task-id> --tokens <n> --minutes <m>      # runaway check: verdict continue|stop (stop: past 2x `Budget` or 2x the p90 duration, or a loop; `check` already logged `task.stopped`)
cx-exec.mjs verify <dir> <task-id> --report <file>
cx-exec.mjs done <dir> <task-id> --report <file> --commit <sha> --model <m> --effort <e> (--tokens <n> | --batch <id> --batch-tokens <n>)
cx-exec.mjs fail <dir> <task-id> [--reason <text>]                  # failed worker report: ledger task.failed
cx-exec.mjs status <dir> <task-id> <pending|blocked: <reason>|deferred until <ISO time>|stale|skipped|abandoned>   # a status no other command writes; pending = reopen
cx-exec.mjs stopped <dir> <task-id> --agent <worker id>      # after TaskStop: kills its runs, saves evidence/<task>-stopped-<n>.patch, resets its files
cx-exec.mjs claim <pr-merged <n> | pushed <branch> | plugin-synced | commit-on-main <sha>>   # exit 0 = true
cx-state.mjs idle <dir>                                     # headless, only deferred tasks left: ledger exec.idle
cx-exec.mjs gate <dir> --tasks <id> <id> ... [--failed <spec file>...] [--repo <path>]   # commands[] to run; with --failed: reopen[] task ids
cx-exec.mjs run <dir> <task-id> --gate [--repo <path>] -- "<shell command>"   # logged, cached by content key, exit passed on
cx-git.mjs start <dir> --repo <path>
cx-git.mjs commit <dir> <task-id> --repo <path> --files <path>...
cx-state.mjs converge <dir> [--repo <path>] [--record '{"changed":N,"decisions":M,"acceptance":[{"line":1,"evidence":"..."}]}']   # every task done: checklist, the Acceptance lines and `record` (area files, touched areas, uncovered files, missing ids); --record: evidence per Acceptance line, converged + ledger
cx-state.mjs converge <dir> --docs '{"draft":true,"skip":[{"ids":"D1 D3","why":"<reason>"}]}' [--repo <path>]   # before the final gate, L2 and up (below: applies false): draft:true writes the entries converge drafted; checks docs/areas of the work dir, every D<n> and R<n>.<m> carried or skipped; commits docs/areas, writes evidence/record.md, ledger record
lint-spec.mjs <dir>
cx-git.mjs finish <dir> --repo <path> [--force "<reason>"]   # refuses a topic that is not converged, or (evidence keys) has no green gate run on the content of the branch
cx-git.mjs merge <dir> --repo <path> [--pr <n>] [--by user] [--force "<reason>"]   # merges the PR when the definition of done holds and the session mode or the user allows it, then records the merge; exit 2 = it waits (user | check | conflict | merge)
cx-exec.mjs postmerge <dir> --repo <path> [--pr <n>]   # only for a PR someone merged by hand: checks it is merged, logs spec.merged, sets the topic done
cx-spec.mjs work <kind>                                            # the kind of work of the topic: evidence and steps of the user
cx-spec.mjs step <dir> <step> --by user|timeout|nowait [--note "<text>"]    # records a step of the user the kind names
cx-exec.mjs dod <dir> [--ticket <id>] [--repo <path>]   # the definition of done as one list: each point pass, FAIL or n/a; exit 1 while a point fails
cx-state.mjs checkpoint <dir> --state "..." --next "..." [--open "..."]   # every task closed: sets the topic status done when it has no branch (also cx-exec done); a topic with a branch is done at its merge (postmerge)
cx-decide.mjs <point> --input <json|@file>          # task.verdict: prints { id, label, ... }
cx-decide.mjs review.triage --spec <dir> --task <id> --range <a>..<b> [--repo <path>]   # builds its own input (title, files of the range, requirements); prints { id, label, next, ... }
cx-state.mjs resolve <decision-id> <label>               # outcome actually taken (decision.resolved)
cx-state.mjs wait <dir> --session "$CLAUDE_CODE_SESSION_ID" [--tokens <n>]
cx-state.mjs ctx <dir> [--tokens <n>] [--session <id>]      # { tokens, source, window, foldable[], suggest: none|fold|compact }
cx-state.mjs recall <dir> <task-id> [--full]                 # old detail of a closed task: evidence, ledger events, report path
cx-kb.mjs search <text> --limit 3                            # old facts from the knowledge base
```
`wait` prints `{ compact_due, reason, wait_min, workers[] }` (it sets `compact_due` only when the cache would go cold). `pack` returns the tier (`name`, `model`, `effort`, `next`), `kind`, `tasks[]` and the prompt addenda. `verify` and `done` exit 1 with reasons (a `EVIDENCE:` command must have been run through `cx-exec run`; `DESIGN:` is asked for under `design-paths`); `done` is the only record of tokens.
