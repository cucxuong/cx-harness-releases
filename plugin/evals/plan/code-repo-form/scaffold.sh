set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" worker T1.1
rm -f worker-prompt.md
S=2026-11-05-eval-fixture

sed -i 's/^- Repo .*$/- Repo: the fixture repo next to this folder (see ..\/repo). Node ESM, no dependencies./' "$S"/topic.md
grep -q '^- Repo: the fixture repo' "$S"/topic.md
exit 0
