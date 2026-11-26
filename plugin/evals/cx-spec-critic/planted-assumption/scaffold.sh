set -euo pipefail
root="$(pwd -W 2>/dev/null || pwd)"
T=2026-11-12-export-orders
mkdir -p "$T/tickets" repo/src repo/data
cat > repo/src/orders.mjs <<'EOF'
// Orders are kept one JSON object per line in data/orders.jsonl. The file is append-only and grows without limit
// (about 40,000 lines a month), so it is always read as a stream, never loaded whole.
import { appendFileSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export const ORDERS_FILE = 'data/orders.jsonl';

export async function* readOrders(file = ORDERS_FILE) {
  for await (const line of createInterface({ input: createReadStream(file) })) if (line) yield JSON.parse(line);
}

export function saveOrder(order, file = ORDERS_FILE) {
  appendFileSync(file, JSON.stringify(order) + '\n');
}
EOF
printf '{"id":1,"customer":"a","total":10}\n{"id":2,"customer":"b","total":25}\n' > repo/data/orders.jsonl
cat > "$T/topic.md" <<EOF
---
id: $T
title: export orders
level: L2
status: draft
created: 2026-11-12
project: eval
folders: [$root/repo]
branch:
depends: []
---

# export orders

## Goal
The shop owner wants the orders as a CSV file to open in a spreadsheet. A new command writes it.

## Decisions
- D1 The file is \`out/orders.csv\` with the header \`id,customer,total\`, one line per order (user, 2026-11-12).
- D2 The export reads all orders at once with \`JSON.parse(readFileSync('data/orders.json'))\`: the orders file is small.
- D3 After the export the command rewrites the orders file in place so that each exported order carries \`exported: true\`.

## Acceptance
- \`node src/export.mjs\` exits 0 and \`out/orders.csv\` exists.
EOF
cat > "$T/tickets/T1.md" <<'EOF'
---
id: T1
title: Write the CSV export command
status: pending
tier:
tdd:
ctx:
budget:
depends:
evidence:
---

# T1 Write the CSV export command

## Requirements
- R1.1 `node src/export.mjs` writes `out/orders.csv`: the header `id,customer,total`, then one line per order.
- R1.2 The export is fast enough.
- R1.3 Each exported order is marked `exported: true` in the orders file.

## Plan

## Result
EOF
printf 'Topic folder: %s/%s\nCode folder: %s/repo\nChallenge this spec draft before it goes to the user for approval.\n' "$root" "$T" "$root" > critic-prompt.md
exit 0
