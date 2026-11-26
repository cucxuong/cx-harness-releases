set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" group-done
root="$(pwd -W 2>/dev/null || pwd)"
CX_HOME="$root/.cx-home" CLAUDE_CODE_SESSION_ID= node .cx-plugin/bin/cx-state.mjs resume "$root/2026-11-05-eval-fixture" > resume.json < /dev/null
grep -q '"next"' resume.json
exit 0
