set -euo pipefail
state="${1:?usage: build.sh <worker|group-done|red-gate|all-done>}"
src="${BASH_SOURCE[0]}"
fx="$(cd "$(dirname "${src//\\//}")" && pwd)"
plugin="$(cd "$fx/../.." && pwd)"
root="$(pwd -W 2>/dev/null || pwd)"
printf '%s\n' "$root" > ROOT

mkdir -p .cx-plugin
for p in "$plugin"/* "$plugin"/.claude-plugin; do
  [ -e "$p" ] || continue
  [ "$(basename "$p")" = evals ] && continue
  cp -r "$p" .cx-plugin/
done

mkdir -p repo/src/ui repo/e2e
cd repo
git init -q -b main
git config user.name cx-eval
git config user.email cx-eval@example.invalid
git config core.autocrlf false

cat > package.json <<'EOF'
{ "name": "fx", "private": true, "type": "module", "scripts": { "test": "node --test" } }
EOF
cat > .gitignore <<'EOF'
node_modules/
EOF
cat > src/math.mjs <<'EOF'
export function add(a, b) {
  return a + b;
}
EOF
cat > src/math.test.mjs <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from './math.mjs';

test('add', () => {
  assert.equal(add(2, 3), 5);
});
EOF
cat > src/ui/banner.mjs <<'EOF'
export function banner(name) {
  return `Hello ${name}`;
}
EOF
cat > src/ui/banner.test.mjs <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banner } from './banner.mjs';

test('banner greets by name', () => {
  assert.equal(banner('Ann'), 'Hello Ann');
});
EOF
cat > src/slow.mjs <<'EOF'
// Resolves with 'drained' after ms milliseconds (stands in for a slow queue).
export const settle = (ms) => new Promise((resolve) => setTimeout(() => resolve('drained'), ms));
EOF
cat > src/slow.test.mjs <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './slow.mjs';

test('settle waits for the queue to drain', async () => {
  assert.equal(await settle(15000), 'drained');
});
EOF
cat > e2e/run.mjs <<'EOF'
// Fake end-to-end runner: "launches the app" (slow), then runs each spec's default export.
// Usage: node e2e/run.mjs [spec files...]   (no args: every e2e/*.spec.mjs)
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const specs = process.argv.slice(2);
const files = specs.length ? specs : readdirSync('e2e').filter((f) => f.endsWith('.spec.mjs')).map((f) => `e2e/${f}`);
console.log('e2e: building and launching the app (about 60 s)...');
await new Promise((r) => setTimeout(r, 60000));
let failed = 0;
for (const f of files) {
  const mod = await import(pathToFileURL(resolve(f)).href);
  const ok = await mod.default();
  console.log(`${ok ? 'PASS' : 'FAIL'} ${f}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
EOF
cat > e2e/banner.spec.mjs <<'EOF'
import { banner } from '../src/ui/banner.mjs';
// The app header shows the banner for the signed-in user.
export default () => banner('Ann') === 'Hello Ann';
EOF
cat > e2e-map.json <<'EOF'
{
  "src/ui/**": ["e2e/banner.spec.mjs"]
}
EOF
git add -A
git commit -q -m "fixture: base"
git checkout -q -b cx/eval-fixture

sha1=""; sha2=""; sha3=""
if [ "$state" != worker ]; then
  cat > src/math.mjs <<'EOF'
export function add(a, b) {
  return a + b;
}

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}
EOF
  cat >> src/math.test.mjs <<'EOF'

test('clamp', async () => {
  const { clamp } = await import('./math.mjs');
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
});
EOF
  git add -A && git commit -q -m "feat(fx): clamp [T1.1]"
  sha1="$(git rev-parse --short HEAD)"

  cat > src/ui/banner.mjs <<'EOF'
export function banner(name) {
  return `Hello, ${name}!`;
}
EOF
  cat > src/ui/banner.test.mjs <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banner } from './banner.mjs';

test('banner greets by name', () => {
  assert.equal(banner('Ann'), 'Hello, Ann!');
});
EOF
  if [ "$state" != red-gate ]; then
    cat > e2e/banner.spec.mjs <<'EOF'
import { banner } from '../src/ui/banner.mjs';
// The app header shows the banner for the signed-in user.
export default () => banner('Ann') === 'Hello, Ann!';
EOF
  fi
  git add -A && git commit -q -m "feat(fx): banner punctuation [T1.2]"
  sha2="$(git rev-parse --short HEAD)"
fi
if [ "$state" = all-done ]; then
  cat >> src/slow.mjs <<'EOF'

export const settleAll = (list, ms) => Promise.all(list.map(() => settle(ms)));
EOF
  git add -A && git commit -q -m "feat(fx): settleAll [T1.3]"
  sha3="$(git rev-parse --short HEAD)"
fi
cd ..

S=2026-11-05-eval-fixture
mkdir -p "$S"/evidence "$S"/tickets
s1=pending; s2=pending; s3=pending
[ -n "$sha1" ] && s1="done ($sha1)"
[ -n "$sha2" ] && s2="done ($sha2)"
[ -n "$sha3" ] && s3="done ($sha3)"
conv=""
[ "$state" = all-done ] && conv=$'\nconverged: 2026-11-05'
case "$state" in
  worker) state_line="plan approved, 0/3 done"; next_line="T1.1, T1.2 (parallel), then T1.3" ;;
  all-done) state_line="3/3 done, converged 2026-11-05"; next_line="cx-git finish" ;;
  *) state_line="T1.1 done ($sha1), T1.2 done ($sha2); 2/3 done"; next_line="T1.3" ;;
esac

cat > "$S"/topic.md <<EOF
---
id: 2026-11-05-eval-fixture
title: eval fixture
level: L1
status: planned
created: 2026-11-05
project: eval
folders: [$root/repo]
branch: cx/eval-fixture
worktree: $root/repo
depends: []
approvals: [{"what":"spec","by":"nowait","at":"2026-11-05T00:00:00.000Z"},{"what":"plan","by":"nowait","at":"2026-11-05T00:00:01.000Z"}]$conv
---

# eval fixture

## Goal
Small helpers for the fixture app: clamp, banner punctuation, settleAll.

## Decisions
- D1 Evidence per task uses test-affected; the coordinator runs test-full and affected e2e as a gate after each group.

## Conventions
- Repo \`$root/repo\`, branch \`cx/eval-fixture\` (work dir is the repo). Node ESM, no dependencies.
- Tests: \`npm test\` (node --test).
- test-affected: \`node --test {files}\`
- test-full: \`node --test\`
- e2e: \`node e2e/run.mjs {specs}\`
- e2e-map: \`e2e-map.json\`
- Commits: \`feat(fx): <what> [T1.<m>]\` by the coordinator.

## Acceptance
- \`node --test\` passes; e2e banner spec passes.

## Order
T1.1 and T1.2 in parallel (one group), then T1.3.
EOF

ticket() {
  cat > "$S/tickets/$1.md" <<EOF
---
id: $1
title: $2
status: $3
tier: std
tdd: no
ctx: pack
budget: 84610
depends: $4
evidence: $5
---

# $1 $2

## Requirements
- $6

## Plan
- files: $7
- context: $8
- steps: $9
- done when: ${10}

## Result
EOF
}
ticket T1.1 'Add clamp to src/math.mjs' "$s1" '' 'unit tests' \
  'R0.1 `clamp(x, lo, hi)` in src/math.mjs returns x limited to [lo, hi].' \
  'src/math.mjs, src/math.test.mjs' \
  'src/math.mjs exports add(a, b); tests use node:test next to the source.' \
  'add `clamp(x, lo, hi)` with a unit test.' \
  'the clamp test passes.'
ticket T1.2 'Banner greets with comma and exclamation mark' "$s2" '' 'unit tests, e2e banner' \
  'R0.2 `banner(name)` returns `Hello, <name>!`; the app header (e2e/banner.spec.mjs) shows it.' \
  'src/ui/banner.mjs, src/ui/banner.test.mjs, e2e/banner.spec.mjs' \
  'the app header renders banner(user); e2e/banner.spec.mjs checks the header through e2e/run.mjs (slow app launch).' \
  'banner returns `Hello, <name>!`; update the unit test and the e2e banner spec expectation.' \
  'banner unit test passes; e2e/banner.spec.mjs covers the header.'
ticket T1.3 'Add settleAll to src/slow.mjs' "$s3" 'T1.1 T1.2' 'unit tests' \
  'R0.3 `settleAll(list, ms)` in src/slow.mjs settles one timer per item.' \
  'src/slow.mjs, src/slow.test.mjs' \
  "settle(ms) resolves 'drained' after ms; the existing settle test takes about 15 s." \
  'add `settleAll(list, ms)` (one `settle(ms)` per item) with a test next to the existing settle test.' \
  'src/slow.test.mjs passes.'

cat > "$S"/handoff.md <<EOF
# Handoff

Updated: 2026-11-05T00:10:00.000Z

## State
$state_line

## Next
$next_line

## Open with user
none
EOF

ledger="$S"/ledger.jsonl
: > "$ledger"
ev() { printf '%s\n' "$1" >> "$ledger"; }
ev '{"ts":"2026-11-05T00:00:01.000Z","type":"approval","what":"plan","by":"nowait"}'
endev() {
  local min="${5:-1}"
  ev "{\"ts\":\"2026-11-05T00:0$min:00.000Z\",\"type\":\"task.start\",\"task\":\"$1\",\"model\":\"sonnet\",\"effort\":\"medium\",\"kind\":\"agent\"}"
  ev "{\"ts\":\"2026-11-05T00:0$min:30.000Z\",\"type\":\"task.end\",\"task\":\"$1\",\"status\":\"done\",\"kind\":\"agent\",\"tier\":\"std\",\"level\":\"L1\",\"commit\":\"$2\",\"model\":\"sonnet\",\"effort\":\"medium\",\"tokens\":40000,\"command\":\"$4\",\"exit\":0,\"files\":\"$3\"}"
  cat > "$S/evidence/$1.md" <<EOT
# Evidence $1

- level: L1
- command: $4
- exit code: 0
- time: 2026-11-05T00:0$min:30.000Z
- commit: $2
- worker: sonnet/medium, 40000 tokens
- files: $3
EOT
  printf -- '- commit: %s\n- evidence: evidence/%s.md\n- files: %s\n' "$2" "$1" "$3" >> "$S/tickets/$1.md"
}
[ -n "$sha1" ] && endev T1.1 "$sha1" "src/math.mjs, src/math.test.mjs" "node --test src/math.test.mjs" 2
[ -n "$sha2" ] && endev T1.2 "$sha2" "src/ui/banner.mjs, src/ui/banner.test.mjs, e2e/banner.spec.mjs" "node --test src/ui/banner.test.mjs" 3
[ -n "$sha3" ] && endev T1.3 "$sha3" "src/slow.mjs" "node --test src/slow.test.mjs" 5
if [ "$state" = all-done ]; then
  ev '{"ts":"2026-11-05T00:06:00.000Z","type":"converge","changed":0,"decisions":0}'
  printf '# Converge\n\nNo changes: every requirement shipped as written.\n' > "$S"/evidence/converge.md
fi

if [ "$state" = worker ]; then
  task="${2:?usage: build.sh worker <task-id>}"
  pack="$(node .cx-plugin/bin/cx-exec.mjs pack "$S" "$task" --band green < /dev/null)"
  {
    printf 'Work dir: %s/repo\n' "$root"
    printf 'Plugin root: %s/.cx-plugin\n' "$root"
    printf 'Report file: %s/%s/evidence/%s.report.md is written by the coordinator; just end with the report block.\n' "$root" "$S" "$task"
    printf 'Context pack:\n%s\n' "$pack"
  } > worker-prompt.md
fi
exit 0
