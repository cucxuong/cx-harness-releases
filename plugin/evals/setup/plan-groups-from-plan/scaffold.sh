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
mkdir -p .home/.claude
HOME="$root/.home" USERPROFILE="$root/.home" CLAUDE_CONFIG_DIR="$root/.home/.claude" CX_HOME="$root/.home/.cx-super" CLAUDE_CODE_SESSION_ID= \
  node .cx-plugin/bin/cx-setup.mjs plan > plan.json < /dev/null
grep -q '"items"' plan.json
grep -q '"statusLine"' plan.json
exit 0
