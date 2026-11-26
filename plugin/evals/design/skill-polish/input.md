## Invocation
`/cx:design polish --brief DESIGN.md --gate "node gate.mjs" --shots "node render.mjs {views} {out}"`

Eval notes (this run has no shell and no spec; the design agents are not installed):
- Work dir `.`, a git repo; the last commit but one is the change under review (`./change.diff`); the last commit adds
  `i18n/en.json`. Output folder: `./out/`.
- Treat the gate and the shot command as already run for the first critique: gate passes; current shots are in
  `./shots/current/`, golden shots in `./shots/golden/`. After a fix you cannot re-shoot: say so in the round report
  and count that round as done.
- If a subagent cannot be spawned, do that agent's part yourself, following the skill's rules for it.
