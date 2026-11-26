set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" all-done
sed -i 's/^level: L1$/level: L1\nwork: bugfix/' 2026-11-05-eval-fixture/topic.md
grep -q '^work: bugfix$' 2026-11-05-eval-fixture/topic.md
