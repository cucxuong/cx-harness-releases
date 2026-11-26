# Kinds of task and of coordinator (cx:exec)

Read when `pack` gives a task the kind `inline` or `fork`, or a `ctx_file` (step 2), when you record `done` for an inline
task or a batch (step 4 point 6), and when you run headless or as a `nested` coordinator.

## Kinds of task (step 2)
Spawn by `tasks[].kind`, never by your own guess: `pack` weighs context size, model and budget from the ledger, which you cannot see.
- `inline`: do it yourself (tier `inline`, `pack.tier.model` is null, and L0/L1 work); before it run `cx-exec start <dir> <task-id> --kind inline`.
- `fork`: a fork subagent that inherits your context (task needs it, same model, small ctx and budget). Before spawning it run `cx-exec start <dir> <task-id> --kind fork --model <m> --effort <e> --coord-ctx <your context tokens>` (calibration fits `CX_FORK_MAX_CTX` from it).
- `agent` with `ctx_file` (Ctx `coordinator` but too big to fork): first write the facts the task needs (at most 2000 tokens, nothing the worker can read from the repo) to that path, before spawning.

## `cx-exec done` for a batch or an inline task (step 4 point 6)
- batch: one `done` per task id with the same `--batch <worker id> --batch-tokens <worker total>` instead of `--tokens`;
- inline (you did it yourself): `--model inline --effort none --tokens 0`; `verify` accepts its EVIDENCE without a recorded run (marked inline-unrecorded in evidence).

## Kinds of coordinator
A headless (unattended) coordinator runs on `CX_COORD_MODEL` (default `sonnet`, effort `medium`) and applies the same rules. The watchdog launch passes no effort flag to `claude`, so `medium` is documentation only. A `nested` coordinator is used only when the user asks to watch a task.
