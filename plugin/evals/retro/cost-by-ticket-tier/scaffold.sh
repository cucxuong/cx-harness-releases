set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" all-done
node .cx-plugin/bin/cx-retro.mjs numbers 2026-11-05-eval-fixture --write > /dev/null
exit 0
