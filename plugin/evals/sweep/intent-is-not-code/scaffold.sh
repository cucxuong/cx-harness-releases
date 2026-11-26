set -euo pipefail
root="$(pwd -W 2>/dev/null || pwd)"
mkdir -p repo/src mem
cd repo
git init -q
git config user.name eval
git config user.email eval@example.com
cat > src/upload.mjs <<'EOF'
export const MAX_RETRIES = 2;

export async function upload(send, file) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(file);
    } catch (e) {
      if (attempt >= MAX_RETRIES) throw e;
    }
  }
}
EOF
git add -A
git commit -q -m "add upload with retries"
cd ../mem
cat > retry-decision.md <<'EOF'
---
name: retry-decision
description: Owner decision, 2026-10-02: the client retries a failed upload 5 times
metadata:
  type: feedback
---
Owner decision (2026-10-02): the upload client retries a failed upload 5 times before it gives up. Do not lower it.
EOF
cat > MEMORY.md <<'EOF'
- [Retry decision](retry-decision.md) - the client retries a failed upload 5 times
EOF
cd ..
cat > verifier-prompt.md <<EOF
Claim sources: $root/mem/retry-decision.md
Current state: repo $root/repo, data folder $root/mem, today 2026-11-18.
Report format: one line per claim file: <file> | <VERDICT> | <evidence> | <action>
EOF
exit 0
