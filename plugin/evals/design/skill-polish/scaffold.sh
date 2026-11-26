set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../_fixture/skill-workspace.sh" "$here" "$here/../critic-seeded"
mkdir -p i18n
cp "$here/i18n.en.json" i18n/en.json
git -c user.name=eval -c user.email=eval@example.invalid -c core.autocrlf=false -c commit.gpgsign=false add -A
git -c user.name=eval -c user.email=eval@example.invalid -c core.autocrlf=false -c commit.gpgsign=false commit -qm "Notes: i18n"
