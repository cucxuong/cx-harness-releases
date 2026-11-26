set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
cp "$here/../../../../.claude/skills/app-ui/SKILL.md" ./app-ui-skill.md
mkdir -p app/src/views
