set -uo pipefail
[ $# -ge 3 ] || { echo "usage: run.sh <name> <runs> <case>..." >&2; exit 2; }
name=$1; runs=$2; shift 2
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
node_dir=$(ls -d "$HOME"/.local/node-v*-linux-x64/bin 2>/dev/null | tail -n 1)
export PATH="$node_dir:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export TMPDIR="$HOME/evaltmp"
mkdir -p "$TMPDIR"
OUT=${OUT:-$HOME/evalrun/out}
mkdir -p "$OUT"
cd "$HOME/evalrun/$name" || exit 1
for c in "$@"; do
  sel=(--case "$c")
  label=$c
  case $c in tag:*) sel=(--tag "${c#tag:}"); label=tag-${c#tag:};; esac
  out="$OUT/$name-$label"
  rm -rf "$out" "$out.json"
  echo "== $name $label ($runs runs) $(date -u +%T)"
  claude plugin eval plugin "${sel[@]}" --ablation none --scaffold --trust-plugin --runs "$runs" -j 3 --threshold 0 \
    --keep-temp --no-publish --output-dir "$out" --json "$out.json" --allow-tools Bash Edit Write > "$out.log" 2>&1
  echo "exit $? $(date -u +%T)"
  tail -n 6 "$out.log"
done
node "$here/summary.mjs" "$OUT" "${WHY:+--why}"
