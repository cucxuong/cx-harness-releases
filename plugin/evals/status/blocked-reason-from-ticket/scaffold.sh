set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" worker T1.1
rm -f worker-prompt.md
root="$(pwd -W 2>/dev/null || pwd)"
mkdir -p ws/topics
mv 2026-11-05-eval-fixture ws/topics/
printf '{"schemaVersion":4,"name":"eval","folders":[]}\n' > ws/project.json
sed -i 's/^status: pending$/status: blocked: needs the staging API key from the user/' ws/topics/2026-11-05-eval-fixture/tickets/T1.2.md
grep -q '^status: blocked: needs the staging API key from the user$' ws/topics/2026-11-05-eval-fixture/tickets/T1.2.md
CX_HOME="$root/.cx-home" CLAUDE_CODE_SESSION_ID= node .cx-plugin/bin/cx-state.mjs status --project "$root/ws" > status.json < /dev/null
grep -q '"blocked"' status.json
exit 0
