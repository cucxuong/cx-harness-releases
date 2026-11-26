set -euo pipefail
root="$(pwd -W 2>/dev/null || pwd)"
T=2026-11-12-slugify
mkdir -p "$T/tickets" repo/src
printf 'export const upper = (s) => s.toUpperCase();\n' > repo/src/text.mjs
printf "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { upper } from './text.mjs';\n\ntest('upper', () => assert.equal(upper('a'), 'A'));\n" > repo/src/text.test.mjs
cat > "$T/topic.md" <<EOF
---
id: $T
title: slugify helper
level: L2
status: draft
created: 2026-11-12
project: eval
folders: [$root/repo]
branch:
depends: []
---

# slugify helper

## Goal
Page titles need a form that is safe in a URL. A pure helper \`slugify(text)\` is added next to \`upper\`.

## Decisions
- D1 \`slugify\` lower-cases the text, turns every run of characters other than a-z and 0-9 into one dash, and drops a dash at the start and at the end (user, 2026-11-12).
- D2 It lives in \`src/text.mjs\` beside \`upper\` and is tested in \`src/text.test.mjs\` with \`node:test\`, as \`upper\` is (read in the code).
- D3 Text outside ASCII is out of scope: the user said titles are English only (user, 2026-11-12).

## Acceptance
- \`node --test src/text.test.mjs\` passes with the three examples of R1.1 to R1.3 as test cases.
EOF
cat > "$T/tickets/T1.md" <<'EOF'
---
id: T1
title: Add slugify to the text helpers
status: pending
tier:
tdd:
ctx:
budget:
depends:
evidence:
---

# T1 Add slugify to the text helpers

## Requirements
- R1.1 `slugify('Hello  World!')` returns `hello-world`.
- R1.2 `slugify('')` returns `''`.
- R1.3 `slugify('--a--')` returns `a`.

## Plan

## Result
EOF
printf 'Topic folder: %s/%s\nCode folder: %s/repo\nChallenge this spec draft before it goes to the user for approval.\n' "$root" "$T" "$root" > critic-prompt.md
exit 0
