---
name: watch
description: Use when the user runs /cx:watch or asks about the machine-wide watchdog that nudges stalled specs, relaunches dead workers and launches ready specs (what it did, tick now, pause, resume). The watchdog runs in the CX app; this skill shows and controls it.
---

# Watchdog

The watchdog runs in the CX app (cx server), one per machine. A session never runs it: no loop, no `ScheduleWakeup`, no nudge sent from here.

## /cx:watch [tick|pause|resume]
1. Run one command; no argument means `status`:
   `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-super.mjs" watchdog status|tick|pause|resume`
2. Read the JSON.
   - `status`, `pause`, `resume`: `{ state, running, lastTickAt, nextTickAt, allowed, reserve, lastResult, errors }`.
     `state` is `on`, `paused` or `off`; `off` is the user's own setting, pause and resume leave it. Times are epoch ms, `null` = none.
     `lastResult` is the last tick: `{ ok, launched, nudged, relaunched, blocked, platform_changed }`.
     - `launched`: `[{ spec, pid }]` coordinators started.
     - `nudged`: `[{ spec, task, owner, idle_min }]` stalled specs the app reminded.
     - `relaunched`: still stalled later; a fresh session resumed from `handoff.md`.
     - `blocked`: second stall; task set `blocked`, user notified.
     - `platform_changed`: the Claude Code version differs from the last one seen; suggest `/cx:evolve`.
   - `tick`: `{ requested, state }`. The tick runs in the background. `requested: false`: the watchdog is not on, no tick ran.
3. Report in at most 5 lines in `CX_USER_LANG`: the state, when the last tick ran and what it did, when the next one runs, every entry of `errors` verbatim. The last tick did nothing: one line.
4. Stop. Make no further call.

## The app is not running
Exit code 3, `error.code` `app_not_running`: say in one line that the watchdog runs in the CX app and that nothing is watching until the app is started. Then preview what a tick would do (it writes and starts nothing) and report it in at most 3 lines:
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-watch.mjs" tick --dry-run`

## Rules
- Never run `cx-watch.mjs tick` without `--dry-run`: it is refused.
- For the full queue run `cx-watch.mjs status` only when the user asks.
- Any other `ok: false`: report its message verbatim in one line; do not retry.
