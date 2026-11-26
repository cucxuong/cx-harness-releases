set -euo pipefail
fixture="$(cd "$(dirname "${0//\\//}")" && pwd)"
plugin="$(cd "$fixture/../../.." && pwd)"
agent="$1"
case_dir="$2"
git_c=(git -c user.name=eval -c user.email=eval@example.invalid -c core.autocrlf=false -c commit.gpgsign=false)

cp -r "$fixture/base/." .
"${git_c[@]}" init -q
"${git_c[@]}" add -A
"${git_c[@]}" commit -qm "Notes: base"
if [ -d "$case_dir/change" ]; then
  cp -r "$case_dir/change/." .
  "${git_c[@]}" add -A
  "${git_c[@]}" commit -qm "Notes: change under review"
  "${git_c[@]}" diff HEAD~1 HEAD > change.diff
fi

mkdir -p shots/golden
cp "$fixture/golden/"*.png shots/golden/
if [ -d "$case_dir/current" ]; then
  mkdir -p shots/current
  cp "$case_dir/current/"*.png shots/current/
fi

awk 'n >= 2 { print; next } /^---[[:space:]]*$/ { n++ }' "$plugin/agents/cx-design-$agent.md" > "$agent-prompt.md"
printf '\n' >> "$agent-prompt.md"
cat "$case_dir/input.md" >> "$agent-prompt.md"
