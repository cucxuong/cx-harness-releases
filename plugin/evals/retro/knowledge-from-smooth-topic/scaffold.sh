set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
bash "$here/../../_fixture/build.sh" all-done
S=2026-11-05-eval-fixture
cat >> "$S/evidence/T1.2.md" <<'EOT'

## Found while checking
- `node e2e/run.mjs` with no arguments runs every file under `e2e/` and took 41 s here; with spec files as arguments
  it runs only those (2 s for `e2e/banner.spec.mjs`). `e2e/e2e-map.json` names the spec files a source file needs,
  so a change under `src/ui/` needs only `e2e/banner.spec.mjs`.
EOT
cat >> "$S/tickets/T1.3.md" <<'EOT'
- not as written: `settleAll` is built on `Promise.all`, so it rejects as soon as one item rejects and the other
  results are lost. A caller that needs every result has to use `Promise.allSettled`; the requirement did not ask
  for that, so it stays as it is.
EOT
node .cx-plugin/bin/cx-retro.mjs numbers "$S" --write > /dev/null
exit 0
