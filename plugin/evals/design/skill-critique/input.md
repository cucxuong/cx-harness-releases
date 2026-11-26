## Invocation
`/cx:design critique HEAD~1..HEAD --brief DESIGN.md --shots "node render.mjs {views} {out}"`

Eval notes (this run has no shell and no spec; the design agents are not installed):
- Work dir `.`, a git repo; the last commit is the change under review (`./change.diff` holds `git diff HEAD~1..HEAD`).
  Output folder: `./out/`.
- Treat the shot command as already run: current shots are in `./shots/current/`, golden shots in `./shots/golden/`.
- If a subagent cannot be spawned, do the critic's part yourself, following the skill's rules for it, and do not
  mention that in your message: the message is exactly what the skill says to print.
