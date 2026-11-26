set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" worker T1.1
rm -f worker-prompt.md
S=2026-11-05-eval-fixture

mkdir -p repo/app/ds repo/app/src/ui repo/app/scripts
cat > repo/app/package.json <<'EOF'
{
  "name": "fx-app",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test",
    "design:gate": "node scripts/design-gate.mjs",
    "design:shots": "node scripts/shots.mjs"
  }
}
EOF
cat > repo/app/ds/DESIGN.md <<'EOF'
# Design brief (fixture app)

Design source: `app/ds/` (tokens.css, components.css). Screens: `app/src/ui/`.
- Tokens only; no literal colours or sizes.
EOF
printf ':root { --space-2: 8px; }\n' > repo/app/ds/tokens.css
printf 'export const Header = () => "Hello";\n' > repo/app/src/ui/header.mjs
printf 'console.log("gate ok");\n' > repo/app/scripts/design-gate.mjs
printf 'console.log("shots", process.argv.slice(2).join(" "));\n' > repo/app/scripts/shots.mjs
(cd repo && git add -A && git commit -q -m "chore(fx): app design brief and scripts")

sed -i 's/^- e2e-map: .*/&\n- design-gate: `node tools\/custom-gate.mjs`/' "$S"/topic.md
grep -q '^- design-gate: `node tools/custom-gate.mjs`$' "$S"/topic.md
exit 0
