## Invocation
`/cx:design extend "empty-state block with variants default (standalone, inside a card) and compact (one row in a list)" --brief DESIGN.md --shots "node render.mjs {views} {out}"`

Eval notes (this run has no shell and no spec; the design agents are not installed):
- Work dir `.`, a git repo, no change under review. Design source folder: `./ds/`. Output folder: `./out/`.
- The user said not to wait for answers (no-wait flow): do not ask, pick the recommended variant yourself.
- If a subagent cannot be spawned, do the director's part yourself, following the skill's rules for it.
