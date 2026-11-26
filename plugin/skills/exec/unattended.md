# Unattended coordinator (cx:exec)

Read when `CX_HEADLESS=1` and a user choice is needed. `${CLAUDE_PLUGIN_ROOT}` is the plugin root, as in the script line of SKILL.md.

- A coordinator with no user at the keyboard (`CX_HEADLESS=1`) that needs a user choice: `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" ask <dir> --task <id> --question "<text>" --options "<a>|<b>"`, then `cx-state checkpoint` and stop; the app shows the question and the owner answers there or through Remote Control.
