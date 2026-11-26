---
name: evolve
description: Use to review harness metrics (tokens per task by tier, retries, escalations, overrides, stalls, guard asks) and to record an improvement as a proposal file. Wraps cx-evolve signals, propose, apply and watch.
---

# Evolve

## Signals
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" signals --project <name|path> [--days 7 | --since <iso>] [--until <iso>]`
Prints tokens per task by tier (batch tokens counted once, split evenly per task), retries, escalations, user overrides, stalls, driver caps, guard asks by rule, capacity error.

## Propose
Pick a metric that looks off, draft the change as a unified diff, then:
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" propose --project <p> --spec <file.json>`
Spec JSON: `title, kind (knowledge|convention|threshold|skill|agent|hook|mod|template|setting), target (path), component (system-prompt|guardrails|memory|tool-guidance|subagents|skills|scripts|plugins), scope (invariant|domain), metric, baseline, expected, evidence[] (ledger refs), diff`, optional `repo` (target git repo) and `flow` (ledger `flow` of the affected runs).
`component` and `scope` are required; `propose` rejects a spec without both. `invariant` = recurring agent problem, target the plugin or global tier; `domain` = one project or workspace, target the workspace or project.
Writes `<ws>/proposals/P<n>-<slug>.md` with status `open`. Does not apply it.
Metric (lower is better): `retries`, `user_overrides`, `stalls`, `driver_caps`, `guard_asks[.<rule>]` (per run), `escalations` (rate per decision call, judged over windows of >= 200 calls, worse only when >10% worse and significant, z >= 1.65), `tokens_per_task`, `capacity_error`.

## Mine failures
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" mine-failures --project <p> [--since <days>] [--dry-run]`
Reads `loop.redirect` events and transcripts (incl. subagents) of the window. The same normalized error in >= 3 tasks across >= 2 specs, with the step that resolved it, becomes an open `convention` proposal (triggers, evidence event ids, token cost of the failed attempts). Review it, then apply it below; nothing is written to knowledge until then (backup recorded).

## Apply
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" apply P<n> --project <p> [--repo <path>] [--runs 5]`
- Workspace `CX_EGRESS=strict`: proposal and diff must pass scrub (no customer, contact, host, term or residual risk), else status `held`.
- `git apply --check`, then apply. Target files with local changes: `held`.
- knowledge, threshold: no eval. skill, agent, hook, mod, template, setting: `npm test` in the target repo must pass, else the change is checked out back and status `held` with the reason.
- One commit `evolve: <title> [P<n>]` with only the diff's files. Records `applied_commit`, `applied_at`, `baseline` (metric over the last N runs, else the proposal's baseline), `runs_seen`.
- Strict workspace: pushes to the repo's remote (origin first) when one exists. Never force, never `--no-verify`.

## Watch
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" watch [P<n>] --project <p> [--runs 5]`
No id: every `applied` proposal. Counts `task.end` runs of the flow after `applied_at`; below N: `watching`. At N: metric worse than baseline by more than 10% -> `git revert --no-edit`, status `reverted`, workspace lesson, notify; else `kept`.
