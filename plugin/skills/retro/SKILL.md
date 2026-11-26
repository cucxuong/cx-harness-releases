---
name: retro
description: Use when the user runs /cx:retro, or when a spec reaches done or abandoned. Writes a short retro.md for one spec - numbers from cx-retro, the knowledge the run produced for later work, what failed, candidate lessons.
---

# Retro

Short. Target `retro.md` under 80 lines. English text; the message to the user follows `CX_USER_LANG`.
A retro is not only about mistakes: it records what this run taught that a later run would otherwise relearn.

## Numbers first
Run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-retro.mjs" numbers <spec-dir> --write`. When the spec has no `retro.md` it writes one with the header, `## Cost per task by tier`, `## Trouble`, `## Merged` and the line `knowledge pass: pending`.
- Keep those lines exactly as written. Never add up tokens or count tasks yourself.
- `retro.md` exists with the line `knowledge pass: pending`: add the sections below after the numbers, then remove that line.
- `retro.md` exists without that line: it is finished. Change it only when the user asked for a new retro.

## Inputs (read only these)
- `<spec-dir>/retro.md`: the numbers and the Trouble list.
- `<spec-dir>/topic.md`: Goal and Decisions.
- `<spec-dir>/tickets/*.md`: the `## Result` section of each ticket (what was built, what was not as written).
- `<spec-dir>/evidence/*.md`: headings, failure notes, and what a check found out about the code or a tool.
- `<spec-dir>/ledger.jsonl`: only the events of the tasks the Trouble list names.
- Spec dir: from the user, else `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" resume` shows the current one (field `dir`).

## Add to `<spec-dir>/retro.md`, after the numbers
```
## What worked
- <max 5 bullets, each tied to a task id>

## What failed
- <task id>: <what went wrong> -> <cause>. Include retries, stale tasks, blocked tasks.

## Knowledge learned
- title: <short>
  type: fact | rule | pattern
  body: <one to three sentences: how a part of the code, a tool or the process works, as this run found out>
  applies_when: <one line: the work in which a later run needs this>
  source: <spec id>/<task id>

## Lessons (candidate knowledge entries)
- title: <short>
  body: <one to three sentences, general, no secrets or paths of private repos>
  source: <spec id>/<task id>
  applies_when: <one line: the condition under which this holds>
  evidence: <ledger event ids that support it>
  model: <model that produced it>
  model_tier: <tier that produced it>
  tier: 

## Skill candidates
- <proposed skill name>: <command or tool sequence> (seen in specs: <ids>)

## Cleanup
- converged: <date> | not converged
- <action taken: workers stopped, side sessions closed, temp files removed, worktree and branch removed after merge>

## Top signals (candidate proposals)
- <signal>: <proposed change>
```
- Skill candidates: only sequences repeated in at least two specs; take `skill_candidates` from `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" mine --dry-run`. `none` when empty.
- Cleanup: first line is `converged: <date>` from the `topic.md` frontmatter (set by `cx-state converge --record`), else `not converged`. Then run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" cleanup <spec-dir>`. It lists `stop_workers` (stop the background workers still running) and `close_side_sessions` (close them), and removes temp files. After the PR is merged, run it again with `--merged` to also remove the worktree and local branch.
- Top signals: the top three findings of `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-evolve.mjs" signals`, each as a candidate proposal.
- What failed: one line per entry of the Trouble list that had a cause worth knowing; `none` when the list is empty.
- Knowledge learned: what a later run would otherwise have to find out again. A fact (how a part works, where a thing lives, what a tool does and does not do), a rule the project turned out to have, a pattern that worked. Take it from the Result sections, the Decisions and the evidence. A run with no trouble still taught something when it built or found out something new. Not knowledge: the status of this spec, what the diff already says, user preferences, secrets.
- At most 5 knowledge entries. A run that taught nothing: the one line `- none: <why>`.
- Add each knowledge entry with `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" add --title --body --type fact|rule|pattern --tier project --applies-when --source`.
- Pass the lessons as `cx-kb add --applies-when --evidence --model --model-tier`.
- Leave `tier:` empty. Promotion and scrub are decided later.
- At most 5 lessons. Only lessons that would change future behaviour.

## Then
- Tell the user the three most important findings in at most 5 lines.
- Run automatically when a spec reaches `done` or `abandoned` (R3.12): the closing step of the `resume` flow calls this skill.

## Rules
- Do not invent numbers: the numbers are the ones `cx-retro numbers` wrote.
- Do not edit spec or plan files.
