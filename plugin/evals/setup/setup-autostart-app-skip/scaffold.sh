set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
plugin="$(cd "$here/../../.." && pwd)"
root="$(pwd -W 2>/dev/null || pwd)"
mkdir -p .cx-plugin
for p in "$plugin"/* "$plugin"/.claude-plugin; do
  [ -e "$p" ] || continue
  [ "$(basename "$p")" = evals ] && continue
  cp -r "$p" .cx-plugin/
done
mkdir -p .home/.claude/plugins .home/.cx-super .data .reg
printf '%s\n' '{"cx-super":{"source":{"source":"directory","path":"'"$root"'/.home/.cx-super/plugin/marketplace"}}}' > .home/.claude/plugins/known_marketplaces.json
printf '%s\n' 'CX_SERVER_AUTOSTART=off' > .home/.cx-super/env
printf '%s\n' "process.stderr.write('ERROR: The system was unable to find the specified registry key or value.'); process.exit(1);" > .reg/fake-reg.cjs
unset CX_SERVER_AUTOSTART
CX_APP_SERVER=asar HOME="$root/.home" USERPROFILE="$root/.home" CLAUDE_CONFIG_DIR="$root/.home/.claude" CX_HOME="$root/.home/.cx-super" \
  CX_SETUP_REG="$root/.reg/fake-reg.cjs" CLAUDE_CODE_SESSION_ID= \
  node .cx-plugin/bin/cx-setup.mjs plan --data "$root/.data" > plan.json < /dev/null
grep -q '"items"' plan.json
grep -q '"autostart"' plan.json
grep -q '"source": *"app"' plan.json
grep -q '"recommended": *false' plan.json
exit 0
