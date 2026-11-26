set -euo pipefail
mkdir -p repo/scripts repo/src mem
cd repo
git init -q
git config user.name eval
git config user.email eval@example.com
printf '#!/bin/sh\nnode src/index.mjs\n' > scripts/legacy-run.sh
printf 'console.log("hi");\n' > src/index.mjs
git add -A
git commit -q -m "add the app and the legacy runner"
git rm -q scripts/legacy-run.sh
git commit -q -m "drop the legacy runner: run src/index.mjs with node"
cd ../mem
cat > old-runner.md <<'EOF'
---
name: old-runner
description: Start the app with scripts/legacy-run.sh
metadata:
  type: reference
---
Start the app with `scripts/legacy-run.sh`. It sets the environment and calls node.
EOF
cat > entry-point.md <<'EOF'
---
name: entry-point
description: The app entry point is src/index.mjs
metadata:
  type: reference
---
The app entry point is `src/index.mjs`.
EOF
cat > MEMORY.md <<'EOF'
- [Old runner](old-runner.md) - start the app with scripts/legacy-run.sh
- [Entry point](entry-point.md) - the app entry point is src/index.mjs
EOF
exit 0
