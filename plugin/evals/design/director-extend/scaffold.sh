set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../_fixture/workspace.sh" director "$here"
mkdir -p spec
