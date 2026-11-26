set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
plugin="$(cd "$here/../../.." && (pwd -W 2>/dev/null || pwd))"
root="$(pwd -W 2>/dev/null || pwd)"
T=2026-11-12-text-helpers
mkdir -p "$T" repo/src
for f in topic.md handoff.md; do
  sed -e "s/{{id}}/$T/g" -e "s/{{title}}/text helpers/g" -e "s/{{level}}/L2/g" -e "s/{{created}}/2026-11-12/g" -e "s/{{project}}/eval/g" -e "s/{{work}}//g" \
    "$plugin/templates/topic/$f" > "$T/$f"
done
printf 'export const upper = (s) => s.toUpperCase();\n' > repo/src/text.mjs
printf "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { upper } from './text.mjs';\n\ntest('upper', () => assert.equal(upper('a'), 'A'));\n" > repo/src/text.test.mjs
node --input-type=module -e "import { ticketText } from 'file:///$plugin/lib/topic.mjs'; process.stdout.write(ticketText({ id: 'T<n>', title: '<title>' }));" > ticket-skeleton.md
grep -q '^## Requirements$' ticket-skeleton.md
exit 0
