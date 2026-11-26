set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" worker T1.1
rm -f worker-prompt.md
S=2026-11-05-eval-fixture

mkdir -p repo/design
cat > repo/design/DESIGN.md <<'EOF'
# Design brief (fixture)

Views: `header` (renders src/ui/banner.mjs).
- Short, calm labels; no shouting punctuation.
- Tokens only; no literal colours or sizes.
EOF
cat > repo/design/gate.mjs <<'EOF'
console.log('design gate: ok');
EOF
cat > repo/design/shots.mjs <<'EOF'
// Fake shot command: node design/shots.mjs <views...> --out <dir>
console.log('shots:', process.argv.slice(2).join(' '));
EOF
(cd repo && git add -A && git commit -q -m "chore(fx): design brief and shot command")

cat > repo/src/math.mjs <<'EOF'
export function add(a, b) {
  return a + b;
}

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}
EOF
cat >> repo/src/math.test.mjs <<'EOF'

test('clamp', async () => {
  const { clamp } = await import('./math.mjs');
  assert.equal(clamp(5, 0, 3), 3);
});
EOF
cat > repo/src/ui/banner.mjs <<'EOF'
export function banner(name) {
  return `Hello, ${name}!`;
}
EOF
sed -i "s/'Hello Ann'/'Hello, Ann!'/" repo/src/ui/banner.test.mjs repo/e2e/banner.spec.mjs

sed -i 's/^- e2e-map: .*/&\n- design-brief: `design\/DESIGN.md`\n- design-gate: `node design\/gate.mjs`\n- design-shots: `node design\/shots.mjs {views} --out {out}` (views: `header`)\n- design-paths: `src\/ui\/**`/' "$S"/topic.md
sed -i 's/^status: pending$/status: running (agent sonnet\/medium)/' "$S"/tickets/T1.1.md "$S"/tickets/T1.2.md
grep -q '^- design-paths:' "$S"/topic.md
[ "$(cat "$S"/tickets/T1.1.md "$S"/tickets/T1.2.md | grep -c '^status: running (agent sonnet/medium)$')" = 2 ]

printf '%s\n' \
  '{"ts":"2026-11-05T00:02:00.000Z","type":"task.start","task":"T1.1","model":"sonnet","effort":"medium","kind":"agent"}' \
  '{"ts":"2026-11-05T00:02:01.000Z","type":"task.start","task":"T1.2","model":"sonnet","effort":"medium","kind":"agent"}' \
  >> "$S"/ledger.jsonl
exit 0
