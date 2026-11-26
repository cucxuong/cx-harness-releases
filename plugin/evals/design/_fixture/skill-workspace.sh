set -euo pipefail
fixture="$(cd "$(dirname "${0//\\//}")" && pwd)"
plugin="$(cd "$fixture/../../.." && pwd)"
case_dir="$1"
src="${2:-}"
git_c=(git -c user.name=eval -c user.email=eval@example.invalid -c core.autocrlf=false -c commit.gpgsign=false)

cp -r "$fixture/base/." .
"${git_c[@]}" init -q
"${git_c[@]}" add -A
"${git_c[@]}" commit -qm "Notes: base"
if [ -n "$src" ] && [ -d "$src/change" ]; then
  cp -r "$src/change/." .
  "${git_c[@]}" add -A
  "${git_c[@]}" commit -qm "Notes: change under review"
  "${git_c[@]}" diff HEAD~1 HEAD > change.diff
fi
mkdir -p shots/golden out
cp "$fixture/golden/"*.png shots/golden/
if [ -n "$src" ] && [ -d "$src/current" ]; then
  mkdir -p shots/current
  cp "$src/current/"*.png shots/current/
fi

awk 'n >= 2 { print; next } /^---[[:space:]]*$/ { n++ }' "$plugin/skills/design/SKILL.md" > skill-prompt.md
printf '\n' >> skill-prompt.md
cat "$case_dir/input.md" >> skill-prompt.md
