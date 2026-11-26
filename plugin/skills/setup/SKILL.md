---
name: setup
description: Use when the user runs /cx:setup or asks to configure CX Super (CX Harness), user settings, statusline or the CX data folder (~/.cx-super).
---

# Setup

Wraps `cx-setup`. Run as `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-setup.mjs" <cmd>`. Output is one JSON object. Idempotent: items already in place are not listed, except `server` and `loginStart` (state, always shown).

## Steps
1. Run `plan --data "${CLAUDE_PLUGIN_DATA}"`. Nothing is written.
2. Read `CX_USER_LANG` (env; default `vi`). Show the plan in that language: per item key, current value, proposed value, and note. The settings file path is `settingsPath`. Show `server` as status, never a question: `source`, `autostart` (`on`, `from`), `node` (`version`, `ok`), `missing`.
3. Ask per group with AskUserQuestion, recommended option first (label it "(Recommended)"), second option "Skip". Groups:
   - `askUserQuestionTimeout` (long wait for answers)
   - `permissions.defaultMode` (offered only; if `recommended` is false the current mode is `bypassPermissions`: put "Skip" first and explain why using `note`)
   - `statusLine` (CX statusline; if `note` says it replaces an existing one, say so)
   - `cxHome` + `env` (folders and env file of the data folder; `root` in the plan is its path)
   - `autostart` (writes `CX_SERVER_AUTOSTART=on`: the CX server starts on its own; if `recommended` is false the CX app owns the server: put "Skip" first and say why)
   - `loginStart` (starts the CX server at Windows login; never recommended: "Skip" first; show `on`, and `stale` = the entry names a launcher that is gone)
4. Run `apply --only <accepted keys, comma separated> --data "${CLAUDE_PLUGIN_DATA}"`. A backup `settings.json.cx-bak-<ts>` is written first; report its path.
5. Only if autostart is on after apply (`server.autostart.on`, or `autostart` was accepted): run `node "${CLAUDE_PLUGIN_ROOT}/lib/server-start.mjs"` once and report whether `<root>/app/bridge.json` names a live `pid`. Otherwise run nothing and say the server is not started because autostart is off (left to the CX app when its source is `app`).
6. If `statusLine` was accepted: tell the user to run `/cx:setup` again after a plugin update, which re-writes the path.
7. Projects are not part of setup: `/cx:project` lists, creates and brings in projects (and moves the workspaces of an older data folder in).

## Rules
- Never write `CLAUDE_CODE_EFFORT_LEVEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` or `CLAUDE_CODE_RETRY_WATCHDOG*` anywhere. Unattended env belongs to the watchdog, not settings.
- Apply only keys the user accepted. Every other settings key stays untouched.
- If `allowManagedModsOnly` blocks mods, only report it.
- Login start off: `login-start off --data "${CLAUDE_PLUGIN_DATA}"`.
- If `plan` reports `leftover` (an older `~/.cx-harness` folder next to the data folder in use), tell the user it is a leftover that they may remove by hand. Never delete it.
