## Invocation
`/cx:design audit --brief DESIGN.md --gate "node gate.mjs" --shots "node render.mjs {views} {out}"`

Eval notes (this run has no shell and no spec; the design agents are not installed):
- Work dir `.`, a git repo; the last commit is the change under review (`./change.diff`). Output folder: `./out/`
  (what `cx-project current` would give).
- Treat the gate and the shot command as already run: the gate passed (exit 0, nothing to print); current shots are in
  `./shots/current/`, golden shots in `./shots/golden/`.
- If a subagent cannot be spawned, do that agent's part yourself, following the skill's rules for it.
