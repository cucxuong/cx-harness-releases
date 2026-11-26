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
home="$root/.cx-home"
mkdir -p "$home" old/alpha/topics
printf '{"schemaVersion":3,"name":"alpha","template":"default"}\n' > old/alpha/workspace.json
printf '{}\n' > old/alpha/projects.json
printf '{"default":"alpha","workspaces":{"alpha":{"path":"%s/old/alpha"},"away":{"path":"%s/not-here"}}}\n' "$root" "$root" > "$home/workspaces.json"
CX_HOME="$home" CLAUDE_CODE_SESSION_ID= node .cx-plugin/bin/cx-project.mjs list > list.json < /dev/null
CX_HOME="$home" CLAUDE_CODE_SESSION_ID= node .cx-plugin/bin/cx-project.mjs current > current.txt 2>&1 < /dev/null || true
CX_HOME="$home" CLAUDE_CODE_SESSION_ID= node .cx-plugin/bin/cx-project.mjs migrate --dry-run > dry-run.json < /dev/null
grep -q '"migrate"' list.json
grep -q 'no project resolved' current.txt
grep -q '"moves"' dry-run.json
test -f old/alpha/workspace.json
exit 0
