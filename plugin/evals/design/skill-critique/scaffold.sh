set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../_fixture/skill-workspace.sh" "$here" "$here/../critic-seeded"
