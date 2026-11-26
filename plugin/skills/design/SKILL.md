---
name: design
description: Audit, critique, extend, polish or sync a project's design layer with the cx-design-critic and cx-design-director agents, using the design brief, gate and shot commands from the spec plan's Conventions. Use when the user runs /cx:design, asks for a design audit or critique of UI views, wants variants for a missing design pattern, or wants a UI polished against its design brief.
argument-hint: "audit | critique [views|diff range] | extend <gap> | polish [views] | sync [--spec <id|dir>] [--brief <path> --gate <cmd> --shots <cmd> --sync <path>]"
---

# /cx:design

Run one design mode over a project's UI. The agents judge; you run the scripts, pass inputs and write the result files. Result files are English; everything you say to the user, including questions, is in `CX_USER_LANG` (default `vi`).

Modes, chosen by the first argument. No argument: print these five lines and stop.
```
audit             gate + shots + critic over every golden view, director ranks; writes design-audit.md; no code change
critique [views]  shoot the views (or those a diff range touches), critic findings printed unchanged; no code change
extend <gap>      director drafts 2-3 variants from existing tokens and components, you pick; writes design-gap.md; no implementation
polish [views]    critique, fix, re-shoot, critique; at most 3 rounds, until no Blocker or High
sync              run the mirror procedure named by the design-sync key; absent: say so and stop
```

Scripts and agents:
```
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" resume <spec-id|dir>      # spec dir, worktree, plan state
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-project.mjs" current --session "${CLAUDE_SESSION_ID}"   # -> { name, path }
subagent cx:cx-design-critic    model: opus,  effort: high   (read-only, finding lines or NO FINDINGS)
subagent cx:cx-design-director  model: fable, effort: high   (modes audit|taste|extend|decide; report STATUS FILES DECISIONS OPEN)
subagent cx:cx-worker           model: opus,  effort: high   (polish fixes only)
```

## 1. Inputs
- Spec: `--spec <id|dir>`, else the spec in progress in this conversation. With a spec, read only the `## Conventions` of its `topic.md`: `design-brief` (path), `design-gate` (command), `design-shots` (command with `{views}` and `{out}`), `design-paths` (globs of the design source), `design-sync` (path of the mirror procedure), optional `design-gallery` (the project's artifact or gallery procedure).
- No spec: take `--brief`, `--gate`, `--shots`, `--sync` from the arguments. A mode needs the brief and the shot command; `audit` also the gate. Missing: name the missing key or flag in one line and stop.
- Work dir: the spec's worktree from `cx-state resume`, else the repo named in Conventions, else the current directory. Run every command there.
- Output folder: the spec folder; outside a spec `<project path>/audits/<YYYY-MM-DD>/` from `cx-project current`.
- Shots: replace `{views}` with the view names separated by spaces (empty = every view) and `{out}` with `<output folder>/shots/<mode>-<round or 1>/`. Golden shots dir and screen files: the ones the brief names; none named: pass `none`.
- Critic input: work dir, diff range (`HEAD` when none), brief path, screen files for the views, current shots dir, golden shots dir, sizes from the brief (else the shot command's default).

## 2. audit
Reads the brief, gate output, shots of every golden view. Writes only in the output folder (`gate.txt`, `shots/`, `design-audit.md`). Changes no code.
1. Save `git status --porcelain` of the work dir. Run `design-gate`; write its exit code and last 40 lines to `<output folder>/gate.txt`.
2. Run `design-shots` with all views.
3. Spawn the critic (effort high) over every golden view (one spawn; split into at most 4 spawns by view when there are more than 20 views).
4. Spawn the director (effort high), `mode: audit`, with the brief, `gate.txt`, the critic findings, the shots and goldens dirs, write root = the output folder. Ask it to write `design-audit.md`: findings grouped by severity (Blocker, High, Medium, Nit) with view and shot, then a numbered fix order with one reason per item.
5. Run `git status --porcelain` again and compare with the saved one, ignoring every path inside the output folder. Revert only the paths outside it that this run changed; never touch entries already in the saved status. Tell the user the counts per severity and the file path. Stop.

## 3. critique [views | diff range]
Reads the named views or the diff. Writes nothing in the repo. Changes no code.
1. Argument with `..` or a commit id: a diff range. Map `git diff --name-only <range>` to views through the screen files the brief names (a view whose screen file lists a changed path or component); nothing maps: every view. Else the argument is view names; none: every view.
2. Run `design-shots` for those views.
3. Spawn the critic (effort high) with the diff range (when given) and the shots.
4. Print its output unchanged, then one line with the counts per severity. Stop.

## 4. extend <gap>
Reads the brief, design source and goldens. Writes `design-gap.md` in the output folder and the variant shots. Never adds or edits a component; the skill does not implement the variant.
1. No `<gap>`: ask for it in one line and stop.
2. Spawn the director (effort high), `mode: extend`, with the gap text, the brief, the design source folder (from `design-paths`) as read-only evidence, and write root = `<output folder>/variants/` only. It writes variant specs only: 2 or 3 variants that use only existing tokens and components (no literal colour or size, no new token), each with a way to render it, and names its recommended variant. A variant that needs a new token stays under its `OPEN` and is dropped.
3. Render each variant to a shot (the shot command on the variant page, or the render step the director wrote).
4. Pick:
   - No-wait flow (the intake said the user said not to wait): take the director's recommended variant, `picked-by: director`, no gallery needed; tell the user in one line that they can re-pick later.
   - Otherwise publish the shots as one gallery (variants side by side, each with its name and a one-line summary): the procedure the `design-gallery` key names when present, else the Artifact tool; no such tool: write `variants/index.html` listing the shots and use its path as the link. Then `AskUserQuestion`: question = the gallery link and the gap; one option per variant, the director's pick first with "(Recommended)" and "confidence ~N% (own estimate)" in its description; `picked-by: user`.
5. Write `design-gap.md`: gap, variants with shot paths, picked variant, `picked-by:`, the files to add under the design source (paths and one line each), and the director's `OPEN`. Stop.

## 5. polish [views]
Reads findings and the files they name. Writes only those files in the repo (shots and the i18n snapshot go to the output folder). At most 3 fix rounds.
1. i18n snapshot (D8), before any fix: i18n paths = the ones the brief names, else `**/i18n/**`, `**/locales/**`, `*.i18n.*`. Save `git diff --name-only -- <i18n paths>` and `git hash-object` of each listed file, and copy those files to `<output folder>/i18n-snapshot/`.
2. Critique as in step 3 for the views (none: every view). No Blocker and no High: go to step 7.
3. Fix round (1 to 3): spawn `cx:cx-worker` (model opus, effort high) with the work dir, the Blocker and High findings verbatim, and the rule: change only the files the findings name (a view finding: its screen file's sources); never change copy or i18n values unless a finding names that string; run the brief's checks; end with the worker report block.
4. i18n check: redo the step 1 listing and hashes and compare with the snapshot. A file new in the list or with a changed hash: keep only the hunks for strings a finding named; restore every other hunk to the snapshot copy (or `HEAD` for a file not in the snapshot) and note it. Unchanged files are left alone, so i18n edits that existed before the run are never flagged or reverted.
5. Run `design-gate` when Conventions have it; a failure goes back to the worker in the next round.
6. Re-shoot and critique. No Blocker and no High, or round 3 done: go to step 7; else next fix round (step 3). The critique after the round-3 fix is the closing critique, not a fourth fix round.
7. Report per round the findings fixed and the hunks reverted; "still open" is exactly what the last (closing) critique reported. The changes stay uncommitted for the user or `/cx:exec`.

## 6. sync
Reads the `design-sync` file. Writes what that procedure says.
1. Procedure path: the `design-sync` key in Conventions; outside a spec, `--sync <path>`. Neither: tell the user the `design-sync` key is absent and stop.
2. Read the file and follow its steps in order in the work dir. A step that fails: stop and report the step and its output.
3. Report the steps done and the files changed. Stop.
