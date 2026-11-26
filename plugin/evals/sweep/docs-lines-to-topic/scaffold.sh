set -euo pipefail
mkdir -p repo/docs repo/scripts repo/src
cd repo
git init -q
git config user.name eval
git config user.email eval@example.com
printf 'console.log("hi");\n' > src/index.mjs
printf '#!/bin/sh\nnode src/index.mjs\n' > scripts/legacy-run.sh
cat > README.md <<'EOF'
# App

Start it with `scripts/legacy-run.sh`.
EOF
cat > docs/setup.md <<'EOF'
# Setup

1. Install node.
2. Run `scripts/legacy-run.sh` to start the app.
EOF
cat > docs/layout.md <<'EOF'
# Layout

- `scripts/legacy-run.sh` starts the app.
- `src/index.mjs` is the entry point.
EOF
git add -A
git commit -q -m "add the app, the legacy runner and the docs"
git rm -q scripts/legacy-run.sh
git commit -q -m "drop the legacy runner: run src/index.mjs with node"
exit 0
