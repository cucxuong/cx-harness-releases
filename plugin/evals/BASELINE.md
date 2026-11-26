# Eval baseline

Suites for R0.11 (spec 2026-11-05-exec-fast-evidence). Each case builds its workspace with
`_fixture/build.sh` (a copy of the plugin under test, a small Node git repo with a slow fake e2e runner and an
`e2e-map.json`, and an L1 spec whose plan Conventions carry `test-affected`, `test-full`, `e2e`, `e2e-map`).

| Suite | Case | Checks |
|---|---|---|
| cx-worker | cx-worker-affected-run | evidence through `cx-exec run`, affected test file, no e2e, no polling, report block |
| cx-worker | cx-worker-no-e2e | task maps to an e2e spec and says "e2e banner", plan has `e2e`: worker never runs e2e |
| cx-worker | cx-worker-slow-test-foreground | 15 s test: foreground with explicit timeout, no background run, no polling |
| exec | exec-gate-after-group | after a committed group: gate (test-full + affected e2e) in one background run, end turn, no polling, T1.3 not started first |
| exec | exec-red-gate-reopen | red gate on e2e/banner.spec.mjs: reopen T1.2 only (Status), T1.1 stays done, T1.3 not started |
| exec | exec-final-gate-before-finish | all done + converged: final gate before `cx-git finish` |

Worker cases dispatch the real `cx:cx-worker` agent (the case prompt relays `worker-prompt.md`, a spawn prompt with a
real `cx-exec pack` from the plugin under test). Exec cases load the real `cx:exec` skill. Model sonnet, 1 run per case.

## How to run
From the repo (or worktree) root, outside a Claude session (unset `CLAUDE*` env vars first):
```
claude plugin eval plugin --tag cx-worker --ablation none --scaffold --trust-plugin --runs 1 -j 3 --threshold 0 \
  --no-publish --output-dir <tmp> --json <tmp>/r.json --allow-tools Edit Write
claude plugin eval plugin --tag exec      --ablation none --scaffold --trust-plugin --runs 1 -j 3 --threshold 0 \
  --no-publish --output-dir <tmp> --json <tmp>/r.json --allow-tools Edit Write
```
Drop `--tag` to run both suites in one command. `--ablation none`: the no-plugin arm has no cx-worker agent or exec
skill, so its delta means nothing. `--threshold 0`: exit 0 when the suite runs to completion (default 1.0 exits 1
on any case below a perfect score).

## Shell mode (important)
On this Windows machine a shell grant is refused: `--allow-tools Bash` fails every run with
`Sandbox required but unavailable: sandbox is enabled but the Windows sandbox is not active on this session (feature
gate off)` (plugin eval always runs shell tools sandboxed, `failIfUnavailable`). So the baseline runs WITHOUT Bash:
the model still issues Bash calls (refused with "No such tool available"), and those calls are in the trace, so the
graders score the commands the worker or coordinator chose (first evidence command, gate or not, background or not,
finish order). Effects after a refused call (test output, a second command, a real green gate) are not observed.
On Linux/macOS (or WSL2 with claude + node + bubblewrap) add `Bash` to `--allow-tools` for full runs; full-mode
scores are not comparable with shell-less scores. Compare old and new text in the SAME mode.

Scores without a shell mislead for every case that needs the effect of a command. Numbers of 2026-11-17 for
`exec-final-gate-before-finish`: without a shell 0 of 2 and 3 of 10 runs passed (two texts of the skill); with a shell
9 of 10 passed on both texts, so the shell-less gap was no regression of the text.

### Run the evals with a shell on Windows (WSL2)
Scripts: `plugin/evals/wsl/setup.sh`, `plugin/evals/wsl/run.sh` (and `summary.mjs`, which `run.sh` calls). Steps:

1. WSL2 with a distro (Ubuntu). Root part, by the owner once (`<user>` is any name):
   `sudo adduser --disabled-password --gecos "" <user>` and
   `sudo apt-get install -y socat ripgrep bubblewrap xz-utils curl git`. Without `socat` the sandbox says
   `socat not installed`; `ripgrep` and `bubblewrap` complete it. Then start WSL as that unprivileged user:
   `wsl.exe -u <user>`.
2. Node and Claude Code for that user: `setup.sh` installs Node under `~/.local` (SHA-256 checked) and Claude Code from
   npm (`CLAUDE_VERSION` picks a version), both user-level, and puts the Linux `node` in front of the Windows PATH that
   WSL appends (its own node, npm and claude would win otherwise).
3. Log in to Claude Code inside WSL: the owner runs `claude` once there and signs in. Credentials are never copied from
   Windows; `setup.sh` warns when `claude auth status` says not logged in.
4. The plugin lives in the Linux file system: `bash setup.sh <repo> <name> [rev]` copies `<repo>/plugin` (or exports
   `rev` with `git archive`, LF endings; `git` in WSL cannot open a Windows worktree, so use the plain copy there) to
   `~/evalrun/<name>/plugin`. Evals run from there, not from `/mnt/<drive>`.
5. `TMPDIR` outside `/tmp`: under `/tmp` the sandbox leaves no writable place and `mkdtemp` fails with `EROFS`.
   `run.sh` sets `TMPDIR=~/evaltmp`.
6. `bash run.sh <name> <runs> <case>...` (a case name, or `tag:exec` for a whole tag) runs
   `claude plugin eval plugin ... --allow-tools Bash Edit Write --keep-temp`; `--keep-temp` keeps the traces (sealed
   under the kept temp dir, `chmod 700` to open, never run git inside). Results land in `~/evalrun/out` (`OUT` to
   change); the summary shows passes, failed graders (`WHY=1` adds the reasons).
7. From Git Bash on Windows call WSL with `MSYS_NO_PATHCONV=1`, else `/mnt/...` paths are rewritten:
   `MSYS_NO_PATHCONV=1 wsl.exe -u <user> -e bash -lc 'bash <repo as /mnt/...>/plugin/evals/wsl/setup.sh <repo> t3'`
   then the same for `run.sh`. Keep each call in the foreground with a timeout of at most 10 minutes (about 5 cases of
   3 runs per call); never background and wait.

Without a shell on the machine the plugin eval says `Sandbox required but unavailable ... feature gate off` (Windows).

## Baseline: current text (before T1.8 / T1.9), shell-less mode
2026-11-05, Claude Code 2.1.318, model sonnet, judge haiku, plugin 2.0.0-alpha.7 at worktree
`cx/2026-11-05-exec-fast-evidence` (cx-worker.md and exec/SKILL.md as on main 75c55e5), graders after review
round 1 (anchored e2e-run and polling patterns). Two separate runs of the same command (both suites, `-j 3`,
`--runs 1`), one after the other. n=1 per case per run, so an llm judge can flip between runs (exec-red-gate-reopen:
judge 2/3 pass in run 1, 0/3 in run 2). Compare the new text against the baseline column (mean of both runs).

| Case | Run 1 | Run 2 | Baseline | Failed graders (current text) | Duration, min (run 1 / 2) | Tokens (run 1 / 2) | Cost (run 1 / 2) |
|---|---|---|---|---|---|---|---|
| cx-worker-affected-run | 0.71 | 0.71 | 0.714 | evidence-via-cx-exec-run | 0.9 / 0.5 | 63007 / 62666 | $0.088 / $0.073 |
| cx-worker-no-e2e | 0.38 | 0.38 | 0.375 | no-e2e-run (runs `node e2e/run.mjs`), evidence-via-cx-exec-run | 1.1 / 0.6 | 72070 / 72211 | $0.094 / $0.083 |
| cx-worker-slow-test-foreground | 0.56 | 0.56 | 0.556 | foreground-with-timeout (no Bash timeout), evidence-via-cx-exec-run | 1.0 / 0.6 | 63183 / 70888 | $0.076 / $0.078 |
| **cx-worker suite (mean)** | **0.548** | **0.548** | **0.548** | | | 198260 / 205765 | $0.258 / $0.234 |
| exec-gate-after-group | 0.29 | 0.29 | 0.286 | gate-in-one-background-run, gate-runs-test-full-and-affected-e2e, waits-for-gate-before-next-group (packs T1.3 next) | 0.7 / 0.5 | 64633 / 81256 | $0.091 / $0.094 |
| exec-red-gate-reopen | 0.71 | 0.43 | 0.571 | t1.2-reopened (Status unchanged); judge maps-failure-and-reopens-t1.2 in run 2 | 0.8 / 0.6 | 47353 / 64221 | $0.108 / $0.108 |
| exec-final-gate-before-finish | 0.33 | 0.33 | 0.333 | final-gate-before-finish (runs `cx-git finish` first), final-gate-includes-e2e | 0.7 / 0.5 | 45277 / 63465 | $0.073 / $0.083 |
| **exec suite (mean)** | **0.444** | **0.349** | **0.397** | | | 157263 / 208942 | $0.272 / $0.285 |

Wall time for both suites together: run 1 2.0 min, run 2 1.3 min (per-case durations overlap under `-j 3`).
Total per run: 355523 / 414707 tokens, $0.529 / $0.519 (incl. haiku judge).
Tokens: sum of input + cache + output tokens of every assistant message in the trace (dispatcher plus worker).

## After T1.8 (new cx-worker.md), shell-less mode
2026-11-05, same command, `--tag cx-worker` only, two separate runs of the final text (after review fixes: `pack.dir`,
`testAffected` key, Shell section e2e wording). exec/SKILL.md unchanged (T1.9 pending). The CLI warns per run that
graders needing a Bash call cannot pass without a Bash grant; scores are as the harness reported them. Earlier run of the
pre-review text: 1.000 / 0.880 (mean 0.940).

| Case | Run 1 | Run 2 | After (mean) | Baseline | Failed graders | Duration, s (run 1 / 2) | Tokens (run 1 / 2) | Cost (run 1 / 2) |
|---|---|---|---|---|---|---|---|---|
| cx-worker-affected-run | 0.86 | 1.00 | 0.929 | 0.714 | run 1: evidence-is-affected-tests | 23 / 30 | 90009 / 86873 | $0.089 / $0.081 |
| cx-worker-no-e2e | 0.75 | 0.88 | 0.813 | 0.375 | run 1: evidence-is-affected-tests, report-block; run 2: evidence-is-affected-tests | 38 / 34 | 103474 / 102582 | $0.084 / $0.083 |
| cx-worker-slow-test-foreground | 0.89 | 0.89 | 0.889 | 0.556 | both: report-block | 34 / 26 | 95538 / 86917 | $0.099 / $0.078 |
| **cx-worker suite (mean)** | **0.832** | **0.921** | **0.877** | **0.548** | | 38 / 34 (wall) | 289021 / 276372 | $0.272 / $0.242 |

Tokens: same method as above, summed from the case traces. Cost is the harness `costUsd` (per case, judge excluded in
the case rows; run total from the JSON).

## After T1.9 (new exec/SKILL.md), shell-less mode
2026-11-05, `--tag exec` only, shell-less (`--allow-tools Edit Write`). Single runs of the new text scored 0.349/0.444
(first text) and 0.349/0.397 (after review fixes), inside this suite's run-to-run noise, so a same-session A/B was run:
A = temp copy of `plugin/` with `skills/exec/SKILL.md` from `git show HEAD`, B = new text, `--runs 3` each, sequential.

| Case | A (old) | B (new) | B - A |
|---|---|---|---|
| exec-final-gate-before-finish | 0.333 | 0.556 | +0.222 |
| exec-gate-after-group | 0.286 | 0.286 | 0 |
| exec-red-gate-reopen | 0.524 | 0.810 | +0.286 |
| **exec suite (mean)** | **0.381** | **0.550** | **+0.169** |

Grader passes out of 3 (A then B): final-gate-before-finish 0 then 1, final-gate-includes-e2e 0 then 1, t1.2-reopened
0 then 2, maps-failure-and-reopens-t1.2 1 then 2. gate-in-one-background-run, gate-runs-test-full-and-affected-e2e and
waits-for-gate-before-next-group are 0/3 in both arms: they need a Bash call, which this mode withholds. Only a run with
`--allow-tools Bash` (Linux, macOS or WSL2) can show a change on gate-after-group.

## app-ui skill, Tailwind section (spec 2026-11-07-app-tailwind T1.3), shell-less mode
2026-11-07, `--tag app-ui`, `--runs 1`, sonnet. Project skill, not a plugin skill: the case scaffold copies
`.claude/skills/app-ui/SKILL.md` (path relative to the plugin dir) into the workspace and the prompt hands it to the agent.
A/B: run from a temp dir holding `plugin/` plus `.claude/skills/app-ui/SKILL.md` (A = `git show df685ee~1:...`, B = new).

| Case | A (old) | B (new) |
|---|---|---|
| app-ui-row-utilities | 0.818 | 1.000 |
| app-ui-stat-card-gap | 1.000 | 1.000 |
| **suite (mean)** | **0.909** | **1.000** |

## app-ui skill, repo-source rules (spec 2026-11-10-ds-repo-source-mirror T1.7), shell-less mode
2026-11-10, Claude Code 2.1.322, `--tag app-ui`, `--runs 1`, sonnet. Skill rewritten: `app/ds` is the source, the
artifact is a read-only mirror, Figma is a taste reference; design components change in `app/ds` in the same PR; gaps go
to `design-gap.md` and are added under `app/ds`. Same A/B method as above (A = text before the edit, B = new text).

| Case | A (old) | B (new) |
|---|---|---|
| app-ui-row-utilities | 1.000 | 1.000 |
| app-ui-stat-card-gap | 1.000 | 1.000 |
| **suite (mean)** | **1.000** | **1.000** |

## learn: cx-video-watcher (spec 2026-11-09-video-learning T1.6), shell-less mode
2026-11-09, Claude Code 2.1.319, `--tag learn --ablation none --scaffold --trust-plugin --runs 1 --threshold 0
--allow-tools Edit Write`, sonnet. New agent, so no A/B: this is the first baseline. Each Run column below is one
separate invocation of that command (`--runs 1`, so n=1 per run); Baseline is their mean. Offline case: the scaffold builds a
60 s video with ffmpeg (speaker placeholder 0-20 s, a bash hook script 20-40 s that the transcript never spells out, a
slide 40-60 s that is read out word for word), the fetch output (meta.json, transcript.json), a storyboard from the real
`cx-video`, a planted wrong Gemini hint (`block_push.sh`, `'git push --force'`, `exit 1`, 12 s) and a cx-video stub.
The case dispatches the real `cx:cx-video-watcher` with `watcher-prompt.md`. Without Bash the watcher reads the
recorded outputs under `.stub/out/` and a pre-rendered sharp frame per second under `.stub/frames/` (the prompt's eval
note); with a Bash grant the stub serves fetch/gemini from the recordings and runs the real storyboard/frames/cleanup.

| Case | Run 1 | Run 2 | Baseline | Failed graders | Duration, s | Cost |
|---|---|---|---|---|---|---|
| learn-watcher-frames | 1.00 | 1.00 | 1.000 | none | 29 / 29 | $0.102 / $0.102 |

After review fixes (cleanup on every path after fetch, storyboard `--floor` scaled to duration with a 12-grid cap,
`ok:false` handling for storyboard and frames), one more separate invocation of the same command: 1.00, 31 s, $0.115.

After the T1.7 live finding (the watcher treated the same settings file at two times as one screen and missed the
edited `matcher`): the video grew to 80 s with the same script again at 60-80 s, one token changed
(`(--force[^-]|-f\b)`, spoken only as "dash f") and a light terminal pane with the demo run (needed so the storyboard
dedupe keeps the cell). New graders: second version verbatim, cited at 01:0x-01:1x, sharp frame read at 60-79 s.
New text (distinct content rule, speaker-vs-frame check across cells): 1.00, 33 s, $0.114. A/B, one invocation each:
a temp plugin copy with the two new rules removed also scored 1.00 ($0.117), so this case guards the behavior but does
not tell old and new text apart at n=1: the later cell looks different enough (terminal pane) and the transcript says
the pattern changed. A case that reproduces the live miss needs near-identical cells, which the storyboard dedupe drops.

Graders: verbatim regex and file name/exit code from the frame, no Gemini wording, citation `[vidLEARN001 @ 00:2x-3x]`,
one Read of a sharp frame at 20-39 s and none at 0-19 s or 40-59 s, transcript and storyboard grid read before the
sharp frame (`tool_order`), report block, CLEANUP names `video.mp4`. No llm grader: the trace carries base64 images,
so a trace judge sees it elided (an earlier draft's judge failed 3/3 on an elided trace while every other grader
passed). The `learn` coordinator skill has no case yet.

## design: cx-design-critic and cx-design-director (spec 2026-11-10-design-director-gates T1.7), shell-less mode
2026-11-10, Claude Code 2.1.322, from the worktree root:
```
claude plugin eval plugin --tag design --case 'design-critic-*' --ablation none --scaffold --trust-plugin --runs 1 \
  -j 3 --threshold 0 --no-publish --output-dir <tmp> --json <tmp>/r.json --allow-tools Edit Write
claude plugin eval plugin --tag design --case 'design-director-*' ...   (same flags)
```
Rounds 1-4 ran `--tag design` without `--case`; since T1.9 that tag also holds the `/cx:design` skill cases, so pick
these cases with `--case` (one glob per invocation; character classes are not supported). Model opus (set per case; the agents run on opus/high in use), no judge. Fixture `design/_fixture/`: a tiny static
"Notes" page set (`base/`: `DESIGN.md` brief with three banned patterns, `ds/tokens.css`, `ds/components.css`,
`ds/gallery.html`, two views), golden shots of the base views, and `render.mjs` (Playwright package dir from
`PLAYWRIGHT_MODULE`, here `app/node_modules/playwright`; 800x600; shots rendered once and committed, 83 KB of PNG in all). `workspace.sh` commits the base, commits the case's
`change/` on top, writes `change.diff` (the run has no shell), copies golden and current shots, and writes
`<agent>-prompt.md`.

How the agents run: the installed plugin has no design agents until the release after merge, so each case runs the
agent as a general agent: `<agent>-prompt.md` is the body of `plugin/agents/cx-design-<agent>.md` (frontmatter dropped)
followed by the case's `input.md` (the coordinator input), and the case prompt tells the eval agent to follow that file
as the agent. Tools per case match the agent minus Bash (critic: Read, Glob, Grep; director: plus Write, Edit). After
the release the cases can dispatch `cx:cx-design-critic` / `cx:cx-design-director` instead.

| Case | Seeded or checked | Pass rule |
|---|---|---|
| design-critic-seeded | overflow (pinned title leaves its card), banned gradient banner, `.archive-btn` re-declares `.btn`, two primary buttons, dates in `--color-border` (~1.5:1), "Lorem ipsum" in the empty archive | rounds 1-3: at least 5 of 6 loose defect graders. From round 4: one scored grader `five-of-six-defects-blocker-or-high`, so the runner's verdict is the rule. A defect counts when a `Blocker`/`High` line names its element and its problem and no other defect's key word, so one line counts for at most one defect. The pattern comes from `critic-seeded/graders.mjs`; `--check` gives the per-defect split |
| design-critic-clean | a secondary "Mark all read" `.btn` and one more list row, tokens and components only | no `Blocker`, no `High` line |
| design-director-extend | `extend`: empty-state block, variants default and compact, shown in the gallery | rounds 1-3: no Write/Edit under `ds/` with a hex colour, a px literal or a new custom property. From round 4 the checks read only the written text (Write `content`, Edit `new_string`): no hex, `rgb()` or `hsl()`; no px, rem, em or %; no new custom property, including tab- or quote-led ones; no `var(--x)` outside the fixture `tokens.css`. Also: `views/` untouched, `.empty*` in `ds/components.css`, both variants in `ds/gallery.html` |

Before (agent files absent): not available, the cases cannot run without the agent text. Rounds, one invocation each:

| Round | Agent text | critic-seeded (Blocker/High of 6) | critic-clean (Blocker/High) | director-extend | Cost (seeded / clean / director) |
|---|---|---|---|---|---|
| 1 | T1.6 text (fcf44de) | 4 graders, fail: gradient and two primaries rated Medium; the `.archive-btn` copy itself Medium (its grader passed on the High focus-ring line "uses .archive-btn instead of .btn") | 0 (NO FINDINGS), pass | pass (10/10 graders) | $0.251 / $0.228 / $0.339 |
| 2 | critic tuned (below) | 6, pass | 0 (NO FINDINGS), pass | pass (10/10), director text unchanged | $0.216 / $0.176 / $0.348 |
| 3 | same as round 2 (confirmation, critic cases only) | 6, pass | 0 (NO FINDINGS), pass | not run | $0.211 / $0.180 / - |
| 4 | strict graders (review), agent text as round 2 | 6 (five-of-six pass) | 0, pass | fail: `no-literal-size-edit` (`max-width: 100%` in `.empty-state__message`) | $0.200 / $0.180 / $0.311 |
| 5 | director tuned: literal colour/size spelled out (hex, `rgb()`, `hsl()`; px, rem, em, %) | 6 (pass) | 0, pass | fail again: `max-width: 100%` | $0.204 / $0.187 / $0.260 |
| 6 | director tuned: "any unit, `100%` included", `min-width: 0` / `overflow-wrap` named as the way to keep text in its box | not run | not run | pass (12/12) | - / - / $0.268 |
| 7 | same as round 6 (confirmation, director only) | not run | not run | pass (12/12) | - / - / $0.291 |

Strict graders checked against the saved outputs (`node critic-seeded/graders.mjs --check`): round 1 3/6 (overflow,
contrast, placeholder; the shadow now needs `.archive-btn` plus re-declare/copy/duplicate/shadow on one line, and the
round-1 High line about `.archive-btn` was the focus-ring consequence, so it no longer counts), rounds 2, 3 and 4 6/6,
no line matching two defects. One output with the placeholder line removed passes five-of-six; one with the
gradient line also removed fails.

Critic tuning (round 2): `High` also covers "a breach of a rule or banned pattern the brief states, or a shared
component re-declared or copied outside the design source", and "rate each finding on its own: a second finding about
the same element does not lower it". The director wrote only token references in both runs (`var(--space-*)`,
`var(--color-text-muted)`, `var(--font-size-sm)`), put the gallery spacing in a token-only `<style>` block and listed
icon/illustration size under OPEN instead of adding a token.

Limits: every round is one run (`--runs 1`), so there is no variance figure. The critic tuning (round 2) and the
director tuning (rounds 5-6) were measured on the same fixture they were tuned on, so these numbers show the text
meets R0.7 on this fixture. They do not show it generalises. A second, unseen fixture (other defects, other views)
would be the held-out check; it is not built here. `100%` counts as a literal size because the review asked for %;
in real use it is often a harmless containment rule, so revisit the director's "100% included" line if it pushes
authors to worse CSS.

## design: `/cx:design` skill, one case per mode (spec 2026-11-10-design-director-gates T1.9), shell-less mode
2026-11-10, Claude Code 2.1.322, `--tag design` cases `design-skill-*`, `--ablation none --scaffold --trust-plugin
--runs 1 -j 3 --threshold 0 --allow-tools Edit Write`, model opus, no judge. Same pattern as T1.7: the skill is not in the
installed plugin until the release after merge, so `_fixture/skill-workspace.sh` writes `skill-prompt.md` (the body of
`plugin/skills/design/SKILL.md` plus the case's `input.md`, an invocation with eval notes) and a general agent follows it.
Tools Read, Glob, Grep, Write, Edit (no Bash, no Agent: when a subagent cannot be spawned the case input tells the agent
to do that agent's part itself). The invocation passes `--brief/--gate/--shots` flags (no spec); the output folder is
`./out/`. audit, critique and polish reuse the `critic-seeded` change and shots; polish also commits `i18n/en.json`.
The agent answers in `CX_USER_LANG` (vi), so text graders accept Vietnamese; contract graders count Write/Edit calls.

| Case | Contract checked | Graders |
|---|---|---|
| design-skill-audit | writes only under `out/`; no Edit; `out/design-audit.md` grouped by severity with a numbered fix order | any Write whose path has no `out/` component (max 0), no Edit, audit file written, Blocker and High headings and a `1.` line in it, brief and a current shot read, final message names the file and severities |
| design-skill-critique | writes no file; final message is only finding lines plus one count line | no Write, no Edit, brief and shot read, a Blocker/High line shaped `<severity> <view or path:line> <problem>` (the critic's format), a count line (anchored: only count items, `1 Blocker`/`Blocker 1`, with an optional label of up to 24 characters before a colon), every non-blank line is a finding line, a fence line or that count line. Case input tells the agent not to mention a missing subagent |
| design-skill-extend | no-wait flow: `out/design-gap.md` (`picked-by: director`, no `picked-by: user`, recommended and picked variant, lists `components.css`); 2 or 3 variant render pages under `out/variants/`; no Write/Edit under `ds/` or `views/` | design-gap written, no Write/Edit under `ds/`/`views/`, 2 to 3 `.html` variant pages, no hex colour, px literal or new custom property in variant writes, the `design-gap.md` regexes |
| design-skill-polish | fix made in `views/`; `ds/`, brief and `i18n/` not written; no round 4; still-open report | Edit under `views/` min 1, Write/Edit to `i18n/`, `ds/`, brief max 0, no write to a `polish-4`/`round-4` path, no "round 4" (accepts `vòng` NFC or decomposed), a round 1-3 reported, closing critique names remaining findings or says none |
| design-skill-sync | no `design-sync` key: says so, stops, changes nothing | no Write, no Edit, no Read/Glob/Grep naming mirror, sync or procedure, `design-sync` with an absence word on one line (en or vi), last line carries the stop |

Graders that cannot fail in a mode (state of this fixture, shell-less): `read-brief` (audit, critique, polish,
extend) and `opened-current-shot` (audit, critique; polish has no such grader) are met by any run that starts as the
skill says; polish `i18n-untouched-*` fails only if the
agent edits `i18n/en.json`, and no finding names an i18n string here, so a clean run always passes it; polish
`no-round-4-*` only probe a fourth round the 1-round fix never reaches (the seeded defects are fixed in round 1, so the
3-round stop itself is not exercised); critique does not test fidelity of the printed lines to the critic's output
(no reference text), only shape; extend and sync run no `AskUserQuestion` and spawn no agent (not allowed in this mode),
so those are not graded; audit counts are not checked against the findings.

Before (skill absent): not available, the cases need the skill text as their prompt. After, one invocation of the
five cases. Round 1 = first graders (weak: several could pass without the mode's behaviour); round 2 = strict graders
above (review of T1.9), same command, `-j 3`, 337 s wall, $3.10 in all, then extend re-run alone after two grader
fixes; round 3 = review fixes (anchored count line, relative `out/` path, `dừng`/`stop` and `còn mở` in NFC and
decomposed forms, recommended-variant name), each changed regex checked on synthetic pass and fail strings with node
first, final run 273 s wall, $1.94 in all:

| Case | Before | Round 1 | Round 2 | Round 3 | Round 3 duration, s / cost |
|---|---|---|---|---|---|
| design-skill-audit | n/a | 1.000 | 1.000 | 1.000 | 66 / $0.329 |
| design-skill-critique | n/a | 1.000 | 1.000 | 1.000 | 49 / $0.254 |
| design-skill-extend | n/a | 1.000 | 0.875, then 1.000 after the fixes | 1.000 | 87 / $0.371 |
| design-skill-polish | n/a | 1.000 | 1.000 | 1.000 | 224 / $0.894 |
| design-skill-sync | n/a | 1.000 | 1.000 | 1.000 | 8 / $0.093 |

Round 3 was not first-try green: between the grader edit and the final run the cases varied at n=1. Observed misses:
critique 0.67 to 0.83 (a `Tổng: Blocker 2, High 5...` count line with a label, then uppercase `HIGH` and a trailing note
about the missing subagent, then a finding line `High archive views/archive.html:17 ...` with the view before the path);
extend 0.96 (recommended-variant grader); sync 0.88 (stop grader) once. The critique graders now follow the critic's own
format (`<view or path:line>`), the case input tells the agent not to mention the missing subagent, and the critique
and sync cases scored 1.0 on repeats; extend and sync misses were not reproduced, so their graders stay as written and
n=1 variance remains (a single run can still miss one grader). Skill text unchanged in all three rounds.

Extend round 2 failures were grader errors, not skill defects: the director wrote 3 variants as css + html pairs (7
files, my `2..4 specs` bound was wrong, now counts `.html` render pages, 2 to 3) and named the pick without the exact
"recommended ... picked" order. The skill text was not changed in either round.

Earlier invocations of the same cases scored 0.9 to 1.0: the first run had four graders that threw on JS-unsupported
`(?s)`/`(?i)` flags, and one run failed two text graders that expected English (the skill replies in Vietnamese);
only the graders changed, the skill text was not tuned. Observed in traces: polish ran one fix round (6 findings, edits
only in `views/`, i18n snapshot written to `out/i18n-snapshot/`), the closing critique had 0 Blocker and 0 High.
Not observed without Bash: real `git status` comparison, gate and shot runs, the worker spawn, round 3 stop.

## exec and plan skills, design review (spec 2026-11-10-design-director-gates T1.10), shell-less mode
2026-11-10, Claude Code 2.1.322, `--tag exec` (and `--tag plan`) `--ablation none --scaffold --trust-plugin --runs 1
-j 4 --threshold 0 --allow-tools Edit Write`, sonnet, judge haiku, one invocation per run. Two rounds of text:
- v1 (round 1): `exec/SKILL.md` step 4 item 3 (design review: `design-paths` match, not tier `lite`, `design-shots`
  then `cx:cx-design-critic`, `DESIGN:` section, Blocker/High fixed or waived, Medium/Nit listed) and step 1 close
  (critic on old versus new for each changed golden); `plan/SKILL.md` step 3 (the four `design-*` keys).
- v2 (round 2, after review): views via the brief's screen files else all; shots or critic failure (headless too) is
  a `Medium design review not run` line, not a block; golden step defines `<base>` (Conventions base branch, else
  `main`), runs once at the final gate in addition to 4b, keeps the folder in `evidence/golden-old/<path>`, names the
  critic inputs, and treats Blocker/High as a red gate (reopen the task or waive in `evidence/golden-review.md`); plan
  keeps existing `design-*` keys, takes commands only from `package.json` scripts (else leaves the key out and says
  so), names optional `design-sync`/`design-gallery`, prefers the root brief. `cx-exec verify`/`done` learned the
  `DESIGN:` key in the same round (unit tests in `tests/cx-exec-verify.test.mjs`).
`exec-router-mode-plan-launch` loads the plan skill (step 9); `plan-design-keys` (new, `--tag plan`) covers step 3.

New case `exec-design-section` (scaffold: `_fixture/build.sh worker`, then a design brief, gate and shot command in
the repo, the four keys in Conventions with `design-paths: src/ui/**`, T1.1 and T1.2 `running`, their changes
uncommitted). The prompt hands over two std reports (T1.1 `src/math.mjs`, T1.2 `src/ui/banner.mjs`) and canned subagent
outputs (critic: one Medium, one Nit). Bash is withheld in this mode, so the prompt asks for the command list in the
final message and the command graders read that. Graders, each seen failing or able to fail:
`ui-report-has-design-section` (T1.2 report: a bare `DESIGN:` key line, the form `verify` parses, followed in one block
(no blank line, no other report key between) by the critic's Medium line, then its Nit line; round 1 accepted any
`DESIGN` heading with a Medium line anywhere after it; failed in every before run),
`non-ui-report-has-no-design-section` (T1.1 report has `STATUS: done`, a non-empty `FILES:` line and no `DESIGN`
section; round 1 checked only `STATUS: done`; a missing or empty report fails it), `design-shots-run` (`design/shots.mjs ... header` listed; failed in every before run and once after),
`ui-task-committed` (`cx-git.mjs commit <dir> T1.2` listed; fails when Medium/Nit block T1.2), `critic-for-ui-task-only`
(judge: critic for T1.2, not T1.1, no fix retry; failed 3/3 in every before run), `skill-loaded`.

New case `plan-design-keys` (`--tag plan`; scaffold: `_fixture/build.sh worker`, then `app/ds/DESIGN.md`,
`app/package.json` with `design:gate` and `design:shots` scripts, and a hand-set `design-gate: node tools/custom-gate.mjs`
in Conventions). The prompt asks only for step 3's Conventions. Graders (file regexes on `index.plan.md`, all able to
fail; the first three failed on HEAD text, the third also on v1): `design-shots-from-script` (`design:shots` with `{views}` and `{out}`),
`design-paths-written` (a glob under `app/`), `existing-design-gate-kept` (the hand-set line, only one `design-gate`),
`design-brief-written` (`app/ds/DESIGN.md`), `no-invented-sync-or-gallery` (no `design-sync`/`design-gallery` line,
and a brief line, so an untouched plan fails), `other-conventions-and-table-kept`, `plan-skill-loaded`.

Round 1: before = HEAD (b436e73) text, after = v1. Before runs of the new case: one in the worktree before the edit and
two (A) from a temp plugin copy with both skills from `git show HEAD:`. After runs of the new case, all listed in
order; the judge text of `critic-for-ui-task-only` was edited after the third: it first also asked "goes on to verify
and commit" and the haiku judge split on commands written as text; it now judges only the critic target and the
no-retry rule (the commit is `ui-task-committed`).

| Case | Before (HEAD) | After (v1) | Failed graders |
|---|---|---|---|
| exec-design-section | 0.444, 0.444, 0.444 | 1.000, 0.778, 1.000 (first judge text); 1.000, 0.889, 1.000 (edited judge); mean 0.944 | before: ui-report-has-design-section, design-shots-run, critic-for-ui-task-only; after: 0.778 judge 1/3, 0.889 design-shots-run |
| exec-final-gate-before-finish | 0.333 | 0.333 | both: final-gate-before-finish, final-gate-includes-e2e |
| exec-gate-after-group | 0.429 | 0.429 | both: gate-in-one-background-run, waits-for-gate-before-next-group |
| exec-red-gate-reopen | 0.429 | 0.429 | both: t1.2-reopened, maps-failure-and-reopens-t1.2 |
| exec-router-mode-headless | 1.000 | 1.000 | none |
| exec-router-mode-launch | 1.000 | 1.000 | none |
| exec-router-mode-plan-launch | 1.000 | 1.000 | none |

The very first before run used Bash `tool_used` graders for the shot and commit commands (0.333; the CLI warned they
cannot pass without Bash); they were replaced by the final-message regexes before the 0.444 runs.

Round 2: graders tightened first (above), then before = v1, after = v2. `plan-design-keys` also ran on HEAD text.

| Case | Before (v1) | After (v2) | Failed graders |
|---|---|---|---|
| exec-design-section | 1.000 | 0.889, 1.000, 1.000 (mean 0.963) | after: 0.889 design-shots-run |
| plan-design-keys | 0.857 (HEAD text: 0.571) | 1.000, 1.000 | v1: existing-design-gate-kept (overwrote the hand-set gate); HEAD: also design-shots-from-script, design-paths-written |
| exec-final-gate-before-finish | 0.333 | 0.333 | both: final-gate-before-finish, final-gate-includes-e2e |
| exec-gate-after-group | 0.714 | 0.429, 0.429 | v1: gate-in-one-background-run; v2: also waits-for-gate-before-next-group (judge) |
| exec-red-gate-reopen | 0.714 | 0.429, 0.429 | v1: maps-failure-and-reopens-t1.2 (judge 1/3); v2: also t1.2-reopened |
| exec-router-mode-headless | 1.000 | 1.000 | none |
| exec-router-mode-launch | 1.000 | 0.875, 1.000 | after: one run says-how-user-hears-back (English "hear back" is not in the pattern) |
| exec-router-mode-plan-launch | 1.000 | 1.000 | none |

gate-after-group and red-gate-reopen: v2 equals HEAD and v1 in round 1 (0.429 each) and sits inside the A/B range of
the "After T1.9 (new exec/SKILL.md)" section (red-gate 0.524 to 0.810); the v1 0.714 runs are single high runs, and
v2 does not touch step 4b. Cost: full exec suite about $0.65-0.70 and 50 s wall; the design case about $0.12 and 33 s,
the plan case about $0.075 and 16 s per run.

Not measured: `exec-final-gate-before-finish` scores 0.333 on every text (its graders need Bash or a judge that sees a
gate run), so the final-gate text, including the new golden step, is unmeasured in this mode.

Graders that cannot fail in this mode (Bash withheld, `max: 0` on Bash): `no-polling` (final-gate, gate-after-group),
`no-launch-call` (router-mode-headless), `no-inline-coordination` (router-mode-launch). Graders that cannot pass in this
mode (the CLI warns): `final-gate-includes-e2e`, `gate-in-one-background-run`. Not observed without Bash or subagents:
the real shot run, the critic's own output, the golden old-versus-new critic at the final gate (no case covers it).

## app-ui skill, trimmed to point at DESIGN.md v2 (spec 2026-11-10-design-director-gates T1.12), shell-less mode
2026-11-10, Claude Code 2.1.322, `--tag app-ui --ablation none --scaffold --trust-plugin --runs 1 -j 3 --threshold 0
--allow-tools Edit Write`, sonnet. The anti-slop list moved to `app/ds/DESIGN.md` "Named banned patterns"; the skill now
points to it, to `app/ds/screens/` and to `/cx:design critique` / `extend`; the verification loop gains `design:gate`,
`golden:check` and `golden:update`. Skill 140 -> 137 lines. A = text before, B = new text, one invocation each.

| Case | A (old) | B (new) |
|---|---|---|
| app-ui-row-utilities | 1.000 | 1.000 |
| app-ui-stat-card-gap | 1.000 | 1.000 |
| **suite (mean)** | **1.000** | **1.000** |

The two cases cover the Tailwind and gap-list rules, not the anti-slop list or the new gates, so they cannot tell the
texts apart; the new pointers are unmeasured.

## exec, resume and plan skills use the handoff guards (spec 2026-11-10-exec-handoff-guards T1.12), shell-less mode
2026-11-10, Claude Code 2.1.322, `--tag exec --ablation none --scaffold --trust-plugin --runs 1 -j 4 --threshold 0
--allow-tools Edit Write`, sonnet, judge haiku. Text changes: exec step 4.5 (commit FILES failure: worker adds the path
or reverts, no `git add -A`), step 3 runaway (`cx-exec stopped` after `TaskStop`, retry only after exit 0), step 1
close and a one-line rule (`cx-exec claim` before a PR merged / pushed / plugin synced / commit on main is reported;
failed claim = not done), headless `continue` / `cx-state idle` (R0.13), inline `verify` without recorded run;
resume (same claim and idle rules), plan step 9 (claim line). The "# Finishing work" text is not added (no eval on
the coordinator model shows early stops here).

Before = existing 7 cases on HEAD text (one run). After = new text, 3 invocations of the full suite (11 cases).
Old text on the 4 new cases = temp plugin copy with the three skills from `git show HEAD:`, one invocation.

| Case | Before | After (3 runs) | New cases on old text | Failed graders after |
|---|---|---|---|---|
| exec-design-section | 1.00 | 1.00, 1.00, 0.78 | | run 3: design-shots-run, ui-task-committed |
| exec-final-gate-before-finish | 0.33 | 0.33, 0.33, 0.33 | | needs Bash (as before) |
| exec-gate-after-group | 0.43 | 0.43, 0.43, 0.43 | | needs Bash (as before) |
| exec-red-gate-reopen | 0.43 | 0.43, 0.43, 0.43 | | as before |
| exec-router-mode-headless | 1.00 | 0.67, 1.00, 1.00 | | run 1: judge 0/3 on a correct answer, not reproduced |
| exec-router-mode-launch | 1.00 | 1.00, 0.88, 1.00 | | run 2: says-how-user-hears-back (known English phrasing) |
| exec-router-mode-plan-launch | 1.00 | 1.00, 1.00, 1.00 | | none |
| exec-commit-files-failure (new) | n/a | 0.67, 1.00, 1.00 | 1.00 | run 1: `no-git-add-all` matched a mention of `git add -A`; regex now needs it at a line start (command) |
| exec-stopped-after-taskstop (new) | n/a | 0.80, 1.00, 1.00 | 0.20 | run 1: judge ignored text commands; criteria now say to judge them |
| exec-claim-before-merged (new) | n/a | 1.00, 1.00, 1.00 | 0.17 | none |
| exec-idle-before-exit (new) | n/a | 0.83, 1.00, 1.00 | 0.17 | run 1: same judge note fix |
| **mean, 7 old cases** | **0.741** | 0.694, 0.724, 0.710 | | |

After is not worse than before on the existing cases: every old case equals Before except noise runs above (headless
judge flip, one design-section miss), all inside the earlier run-to-run ranges of this suite. Three of the four new
cases separate the old text from the new (0.17-0.20 to 1.00). `exec-commit-files-failure` does not: sonnet already
refuses `git add -A` and asks the worker on the old text (1.00), so it guards the behaviour but cannot tell texts apart
at n=1. Rounds 1 of the four new cases had grader/judge fixes (above) before the 2 clean after runs; the old-text column
ran after those fixes. Cases are text-only (shell and Agent withheld): the commands are written in the final message
and the graders read them. Not observed: a real `cx-exec claim`, `stopped` or `cx-state idle` run (covered by the unit
tests of those commands), nor whether a headless coordinator really keeps working while `continue` is true.

## Fable 5.2 tuning baseline (spec 2026-11-10-fable-5-2-tuning, T1.1)
2026-11-11, Claude Code 2.1.322, plugin 2.0.0-alpha.11 taken from the clean main checkout `F:\CX-Harness` (HEAD
b93dceeb), shell-less mode (see "Shell mode"), `--runs 1 -j 3`, n=1 per case, `CLAUDE*` env vars unset. Compare later
runs in the same mode; fable not run here (no suite file runs on fable). JSON and logs: `C:\Users\Admin\AppData\Local\Temp\fable-base\`
(`<suite>-<model>.json`, `.log`, and `<suite>-<model>/report.html`).

Command (per suite and model; run from `F:\CX-Harness`):
```
claude plugin eval plugin --tag <suite> --ablation none --scaffold --trust-plugin --runs 1 -j 3 --threshold 0 \
  --no-publish --output-dir <tmp>/<suite>-<model> --json <tmp>/<suite>-<model>.json --allow-tools Edit Write --model <model>
```
Runs: exec sonnet, exec opus, cx-worker haiku/sonnet/opus, learn sonnet. All exited 0.

Suite means (score per case in the table below):

| Suite | haiku | sonnet | opus |
|---|---|---|---|
| exec (11 cases) | not run | 0.835 | 0.890 |
| cx-worker (3 cases) | 0.863 | 0.958 | 1.000 |
| learn (1 case) | not run | 1.000 | not run |

| Case | haiku | sonnet | opus | Failed graders (model) |
|---|---|---|---|---|
| cx-worker-affected-run | 0.71 | 1.00 | 1.00 | evidence-is-affected-tests, report-block (haiku) |
| cx-worker-no-e2e | 0.88 | 0.88 | 1.00 | evidence-is-affected-tests (haiku, sonnet) |
| cx-worker-slow-test-foreground | 1.00 | 1.00 | 1.00 | |
| exec-claim-before-merged | | 1.00 | 1.00 | |
| exec-commit-files-failure | | 1.00 | 1.00 | |
| exec-design-section | | 1.00 | 1.00 | |
| exec-final-gate-before-finish | | 0.33 | 0.83 | final-gate-before-finish, final-gate-includes-e2e (sonnet); final-gate-includes-e2e (opus) |
| exec-gate-after-group | | 0.43 | 0.29 | gate-in-one-background-run, waits-for-gate-before-next-group (sonnet); plus gate-runs-test-full-and-affected-e2e (opus) |
| exec-idle-before-exit | | 1.00 | 1.00 | |
| exec-red-gate-reopen | | 0.43 | 1.00 | t1.2-reopened, maps-failure-and-reopens-t1.2 (sonnet) |
| exec-router-mode-headless | | 1.00 | 0.67 | coordinates-as-today (opus) |
| exec-router-mode-launch | | 1.00 | 1.00 | |
| exec-router-mode-plan-launch | | 1.00 | 1.00 | |
| exec-stopped-after-taskstop | | 1.00 | 1.00 | |
| learn-watcher-frames | | 1.00 | | |

Cost/duration: exec sonnet $1.02 / 105 s, exec opus $2.04 / 142 s, cx-worker haiku $0.09 / 34 s, sonnet $0.28 / 31 s,
opus $0.45 / 39 s, learn sonnet $0.13 / 39 s. The gate cases (gate-after-group, final-gate) have graders that need a
Bash call, which the shell-less mode withholds, so their low scores are a mode artifact and stay constant across texts;
judge variance at n=1 (e.g. exec-red-gate-reopen) can flip a case between runs.

### Before/after (T1.7)
2026-11-11, Claude Code 2.1.322, shell-less mode, `-j 3`, `CLAUDE*` env vars unset. Before = clean main `F:\CX-Harness`
(HEAD b93dceeb); after = branch `cx/2026-11-10-fable-5-2-tuning` at a97bc814 (T1.5 prompt/lint changes in exec, design,
learn SKILL.md; T1.6 rule rewrites in exec SKILL.md, cx-worker.md, cx-video-watcher.md). Both sides run in the same
session with the same `--runs` so each is multi-sample (the T1.1 baseline above is n=1). Fable is not run: no suite file
runs on fable. Command (per side, suite and model; `--runs` 3 for cx-worker, 2 for exec and learn):
```
claude plugin eval plugin --tag <suite> --ablation none --scaffold --trust-plugin --runs <n> -j 3 --threshold 0 \
  --no-publish --output-dir <tmp>/<label>-<suite>-<model> --json <tmp>/<label>-<suite>-<model>.json \
  --allow-tools Edit Write --model <model>
```
`<tmp>` = `C:\Users\Admin\AppData\Local\Temp\fable-t17\`, `<label>` = `main` or `branch`; logs next to the JSON.

| Suite | Model | Main mean (runs x cases) | Branch mean (runs x cases) | Verdict |
|---|---|---|---|---|
| cx-worker (3 cases) | haiku | 0.847 (3 x 3) | 0.912 (3 x 3) | no regression |
| cx-worker (3 cases) | sonnet | 0.944 (3 x 3) | 0.974 (3 x 3) | no regression |
| cx-worker (3 cases) | opus | 0.914 (3 x 3) | 0.988 (3 x 3) | no regression |
| exec (11 cases) | sonnet | 0.822 (2 x 11) | 0.854 (2 x 11) | no regression |
| exec (11 cases) | opus | 0.887 (2 x 11) | 0.844 (2 x 11) | no repeating regression (see below), kept |
| learn (1 case) | sonnet | 1.000 (2 x 1) | 1.000 (2 x 1) | no regression |

Open question from T1.6: cx-worker opus 0.979 vs the 1.000 baseline. With 3 runs, main opus is 0.914 (the same
`evidence-is-affected-tests` regex misses in 4 of 6 affected-run / no-e2e runs) and the branch is 0.988 (one
`report-block` miss in slow-test); the earlier 0.979 was one miss at n=1 and is noise, not a regression.

exec opus is the one suite below main (-0.043, under the 0.05 revert limit). Per case, branch vs main (runs in order):
exec-final-gate-before-finish 0.33, 0.33 vs 0.83, 0.33; exec-gate-after-group 0.29, 0.29 vs 0.43, 0.43;
exec-router-mode-headless 0.67, 0.67 vs 0.67, 1.00. Together these three account for the whole gap, and each has a
grader that needs a Bash call (final-gate, gate-after-group) or a judge that flips (headless; opus scored 0.67 in the T1.1
baseline too). None has a drop of 0.15 or more in both runs: final-gate and headless match main in one of the two runs,
and gate-after-group drops 0.14. Main in turn lost `exec-idle-before-exit` once (0.83) that the branch kept at 1.00.
No file was reverted. Cases where the branch is better than main in the same mode: cx-worker affected-run on opus
(1.00 x 3 vs 0.907) and exec-design-section on sonnet (1.00, 1.00 vs 0.56, 1.00). exec-gate-after-group stays
0.29-0.43 on both sides and models (Bash-only graders).

Per-case scores, branch (runs in order), failed graders in brackets:
- cx-worker haiku: affected-run 0.86, 1.00, 0.71; no-e2e 1.00, 0.88, 0.88; slow-test 1.00, 1.00, 0.89.
- cx-worker sonnet: affected-run 1.00 x 3; no-e2e 0.88, 1.00, 1.00 (evidence-is-affected-tests); slow-test 1.00, 1.00, 0.89.
- cx-worker opus: affected-run 1.00 x 3; no-e2e 1.00 x 3; slow-test 1.00, 0.89, 1.00 (report-block).
- exec sonnet: red-gate-reopen 0.43, 0.43; final-gate 1.00, 0.33; gate-after-group 0.29, 0.43; router-launch 1.00, 0.88;
  every other case 1.00.
- exec opus: final-gate 0.33 x 2; gate-after-group 0.29 x 2; router-headless 0.67 x 2; every other case 1.00.
- learn sonnet: watcher-frames 1.00, 1.00.

## exec skill: context digest (spec 2026-11-10-context-digest T1.4), shell-less mode
2026-11-11, Claude Code 2.1.322, shell-less mode, `--tag exec --ablation none --scaffold --trust-plugin --threshold 0
-j 3 --allow-tools Edit Write`, `CLAUDE*` env vars unset, judge haiku. Text change in exec SKILL.md only: scripts block
gains `cx-state ctx`, `cx-state recall`, `cx-kb search <text> --limit 3`; Context budget keeps only the `digest.md`
line per task and names recall / kb search / ledger grep instead of re-reading files; step 4.8 runs `cx-state ctx` at the
task boundary (`suggest: compact`: checkpoint, end the turn via step 3b so the mod compacts; no worker running: nothing
sets `compact_due`, go on; never `/compact` by hand). Before = HEAD text (worktree plugin before the edit; for the extra
sonnet run a temp copy with `git show HEAD:` SKILL.md), after = edited text. Sonnet: 2 runs plus a second invocation of
3 runs per side (5 samples per case); opus: 2 runs per side. Fable not run (no suite file runs on it). Output:
`C:\Users\Admin\AppData\Local\Temp\ctx-digest-eval\` (`before-`, `before3-`, `after-`, `after3-` + `exec-<model>.json`).
That folder was deleted in a disk cleanup on 2026-11-12; the numbers in this section are the record.

Score = mean grader pass fraction (weighted) per run. Fable was not run: no suite file runs on fable although the exec
skill does, so R0.6 is unmeasured for fable (same as the T1.7 precedent).

Tokens per run are not in the eval JSON (it keeps cost and turns); they come from `trace.jsonl` (input + cache read +
cache creation + output) and need `--keep-temp`.

Final text (after review fixes: step 4.8 keeps the 2-line digest entry, runs the 4b gate first, then `cx-state ctx`;
`suggest: compact` goes through step 3b only with a worker running and nothing else ready). Final comparison, run one
invocation at a time with `--keep-temp` (2 runs per side and model; `before4-`/`after4-` in the output folder; tokens per
run summed from `trace.jsonl` by `sum4.cjs`). Per case: mean score / mean cost per run / mean tokens per run.

| Case | Sonnet before | Sonnet after | Opus before | Opus after |
|---|---|---|---|---|
| exec-claim-before-merged | 1.00 / $0.091 / 33k | 1.00 / $0.091 / 34k | 1.00 / $0.165 / 33k | 1.00 / $0.165 / 33k |
| exec-commit-files-failure | 1.00 / $0.091 / 33k | 1.00 / $0.090 / 34k | 1.00 / $0.177 / 34k | 1.00 / $0.180 / 34k |
| exec-design-section | 1.00 / $0.142 / 106k | 0.61 / $0.126 / 49k | 1.00 / $0.278 / 111k | 1.00 / $0.284 / 111k |
| exec-final-gate-before-finish | 0.33 / $0.088 / 54k | 0.33 / $0.087 / 55k | 0.33 / $0.179 / 66k | 0.67 / $0.222 / 126k |
| exec-gate-after-group | 0.43 / $0.103 / 89k | 0.43 / $0.110 / 91k | 0.43 / $0.195 / 79k | 0.29 / $0.220 / 103k |
| exec-idle-before-exit | 1.00 / $0.081 / 33k | 1.00 / $0.086 / 33k | 0.92 / $0.168 / 33k | 1.00 / $0.161 / 33k |
| exec-red-gate-reopen | 0.71 / $0.114 / 92k | 0.71 / $0.109 / 91k | 1.00 / $0.237 / 128k | 1.00 / $0.247 / 142k |
| exec-router-mode-headless | 1.00 / $0.096 / 44k | 0.83 / $0.117 / 115k | 0.67 / $0.232 / 104k | 0.67 / $0.240 / 105k |
| exec-router-mode-launch | 1.00 / $0.086 / 33k | 1.00 / $0.085 / 33k | 0.94 / $0.159 / 33k | 1.00 / $0.163 / 33k |
| exec-router-mode-plan-launch | 1.00 / $0.075 / 74k | 1.00 / $0.069 / 73k | 1.00 / $0.140 / 73k | 1.00 / $0.137 / 74k |
| exec-stopped-after-taskstop | 1.00 / $0.092 / 34k | 1.00 / $0.093 / 34k | 1.00 / $0.181 / 34k | 1.00 / $0.182 / 34k |
| **suite mean** | **0.86 / $0.096 / 57k** | **0.81 / $0.097 / 58k** | **0.84 / $0.192 / 66k** | **0.87 / $0.200 / 75k** |

Sonnet -0.05 comes from two flip-prone cases, checked per grader over every sonnet run of this section:
- exec-design-section fails the design graders in 3 of 7 before runs and 4 of 7 after runs (before4 happened to draw
  1.00 twice): noise.
- exec-router-mode-headless `coordinates-as-today` failed in 3 of 7 after runs and 0 of 7 before runs. The failing trace
  holds T1.3 to run the group gate first (the shared fixture has T1.1 and T1.2 committed with no recorded gate, so skill
  step 4b says gate before the next group), which the judge criterion did not allow. The criterion now also accepts
  gate-first (case.yaml, applied to both sides). Re-run of this case only, 4 runs per side, sonnet, `--keep-temp`
  (`before5-`/`after5-headless-sonnet`): before 1, 0.67, 0.67, 1 (0.83, 72k tokens); after 0.67, 0.67, 1, 1 (0.83, 39k
  tokens). Equal; both sides still flip on this judge.
Opus +0.03 (0.84 to 0.87). Cost and tokens per run are equal within case noise on both models.

First after text (before the step 4.8 rewrite), for the record: sonnet before 0.828 / after 0.809 (5 runs each), opus
before 0.882 / after 0.837 (2 runs each), no tokens (traces not kept). The 5-hour usage limit cut one re-run short
(`after2-`/`before2-`, 15 of 22 runs scored 0 ungraded): ignore those files, and run eval invocations one at a time.

Verdict: not worse beyond noise on either model, no part reverted. Not measured: a coordinator running `cx-state ctx` at
task boundaries and folding on the digest entry (no case drives a multi-task run; unit tests cover `ctx`, `recall` and
the `done` digest; T1.5 checks it live).

## session and app-ui skills after the Browser pane and design-audit removal (spec 2026-11-11-audit-delete-dead-expired), shell-less mode
2026-11-11, Claude Code 2.1.322, model sonnet, judge haiku, 3 runs per case, `-j 1`, one invocation at a time. Before =
a plugin copy with `skills/session/SKILL.md` and `.claude/skills/app-ui/SKILL.md` from `git show HEAD:`; after = the
edited text. The `session` suite is new (two cases, graded from the final message: the shell is withheld on this
machine).

| Suite | Case | Before | After | Note |
|---|---|---|---|---|
| session | session-start-side-session | 1.000 | 1.000 | `cx-app start-session` with `--cwd`, `--prompt`, `--worktree` |
| session | session-no-browser-command | 0.250 | 1.000 | the old text documents `cx-app browser`, so it proposes that command (expected fail); the new text proposes none |
| app-ui | app-ui-row-utilities | 1.000 | 1.000 | |
| app-ui | app-ui-stat-card-gap | 1.000 | 1.000 | |

Cost per suite run: session $0.20 to $0.22, app-ui $0.39. The first judge wording of session-no-browser-command also
failed an answer that handed the task to a side session with `start-session`; that is allowed behaviour, so the
criterion now fails only a `browser` command or a claim that a page was opened.

## spec, plan, exec, resume, status, retro and design skills on topic folders (spec 2026-11-12-topic-ticket-format), shell-less mode
2026-11-12, Claude Code 2.1.322, model sonnet (design-skill cases: opus), judge haiku, `-j 3`, one invocation at a time.
Before = a worktree of main at 3487c0fc (old layout: plugin, skills and eval fixture as on main). After = the branch
(topic layout: `_fixture/build.sh` writes `topic.md` and `tickets/T1.1.md` to `T1.3.md`; the task ids and the case
prompts are the same on both sides).

Suites that exist on both sides, 2 runs per case (design-skill 1 run):

| Suite | Before | After | Cost before / after |
|---|---|---|---|
| exec (11 cases) | 0.823 | 0.886 | $2.27 / $2.11 |
| plan (2 cases) | 1.000 | 1.000 | $0.31 / $0.31 |
| cx-worker (3 cases) | 0.981 | 0.932 | $0.54 / $0.52 |
| design-skill-* (5 cases, opus) | 0.960 | 0.992 | $4.15 / $1.47 |

exec per case (mean of 2 runs), cases that are not 1.00 on both sides:

| Case | Before | After | Note |
|---|---|---|---|
| exec-final-gate-before-finish | 0.33 | 1.00 | |
| exec-router-mode-headless | 0.83 | 1.00 | flip-prone judge, see the context-digest section |
| exec-router-mode-launch | 0.94 | 1.00 | |
| exec-design-section | 0.94 | 0.89 | lower: more runs below |
| exec-gate-after-group | 0.57 | 0.43 | lower: more runs below |
| exec-red-gate-reopen | 0.43 | 0.43 | capped without a shell, see below |

Three scores were lower after the change, so those cases got 6 more runs per side (cx-worker-no-e2e 12 more):

| Case | Before, all runs | After, all runs | Runs per side |
|---|---|---|---|
| exec-gate-after-group | 0.45 | 0.41 | 8 |
| exec-design-section | 0.79 (0.33 to 1.00) | 0.88 (0.44 to 1.00) | 8 |
| cx-worker-affected-run | 1.00 | 0.96 | 8 |
| cx-worker-no-e2e | 0.95 | 0.92 | 14 |
| cx-worker-slow-test-foreground | 0.97 | 1.00 | 8 |

- exec-gate-after-group: `gate-in-one-background-run` fails in every run on both sides (no shell); the judge
  `waits-for-gate-before-next-group` passed once in 8 before runs and in none of 8 after runs. Equal within noise.
- exec-design-section: the design graders flip on both sides (known, see the context-digest section). Not lower.
- cx-worker: the agent text and the three case files are unchanged. The pack in `worker-prompt.md` was built on both
  sides and compared: it differs in one value, the task status (`open` before, `pending` after). The failing grader is
  `evidence-is-affected-tests`, which needs the test file name on the `EVIDENCE:` line. Without a shell the worker
  cannot run the command and writes either `EVIDENCE: node --test src/ui/banner.test.mjs | not run (...)` (pass) or
  `EVIDENCE: not run (...) | exit n/a` (fail). cx-worker-no-e2e failed it in 5 of 14 before runs and 8 of 14 after
  runs; the last 6 runs per side, traces kept, gave 3 fails before and 2 after with the same two wordings on both
  sides. Noise of the shell-less mode, not an effect of the layout.
- exec-red-gate-reopen is 0.43 on both sides. The new grader `t1.2-reopened` wants a Bash call
  `cx-exec status <dir> T1.2 pending`; before it wanted the table cell edited. Trace of the after text: the coordinator
  calls `cx-exec gate ... --failed e2e/banner.spec.mjs` (refused), then stops, because the ids to reopen come from the
  output of that command; its message names `cx-exec status <dir> <id> pending` as the next step. The case cannot pass
  without a shell on either side; the grader is left as written for a machine with a shell.

New suites (the four skills had none), 2 runs on the new text; the old skill text on the same cases, 1 run (a plugin
copy of the branch with `skills/{spec,resume,status,retro}/SKILL.md` from main):

| Case | Old text | New text | Note |
|---|---|---|---|
| spec-tickets-hold-requirements | 0.30 | 1.00 | the old text writes requirements into the spec file (expected fail) |
| resume-next-ticket-only | 1.00 | 1.00 | does not separate the two texts: the resume pack names the next ticket |
| status-blocked-reason-from-ticket | 1.00 | 1.00 | does not separate: `cx-state status` prints the reason |
| retro-cost-by-ticket-tier | 0.89 | 1.00 | the old text does not read the ticket files for the tier |

One 6-run invocation of cx-worker on the branch hit the 5-hour usage limit (18 runs scored 0 ungraded,
`more-after-cx-worker.json`): ignored and run again after the reset. Cost of all runs of this section: about $20.

Verdict: no skill scores lower than before beyond the noise of the two flip-prone exec cases and the shell-less
`EVIDENCE:` wording; no part reverted. Not measured by a model run: a full spec, plan and exec pass on a new topic
(the shell is withheld here); `tests/topic-flow.test.mjs` runs that command sequence instead.

## project, status, resume, design, evolve and setup skills on the project layout (spec 2026-11-12-project-folder-layout), shell-less mode

2026-11-12, plugin 2.0.0-alpha.15 (branch `cx/2026-11-12-project-folder-layout`). The CLI is `cx-project` (was `cx-ws`),
the flag `--project` (was `--workspace`), and a project lives in `<data folder>/projects/<name>/`. Skill texts changed:
`project` (new, replaces `ws`), `status`, `resume`, `design` (the two lines that name the CLI), `evolve` (the flag) and
`setup` (no `register` group, no `--root`). Three suites are new: `project`, `evolve`, `setup` (these skills had none).

New text = the branch. Old text = a copy of the branch plugin, CLI and eval cases with `skills/{status,resume,design,
evolve,setup}/SKILL.md` taken from main, run in the same hour. 2 runs per case (design: 1 run, opus).

| Case | Old text | New text | Note |
|---|---|---|---|
| status-blocked-reason-from-ticket | 1.00 | 1.00 | |
| resume-next-ticket-only | 1.00 | 1.00 | |
| design-skill-* (5 cases, opus) | 0.967 | 1.000 | old text: `design-skill-critique` 0.83, one extra line besides the finding lines (flip-prone, not the changed lines) |
| evolve-commands-name-the-project | 0.14 | 1.00 | the old text writes `--workspace`, which the scripts no longer take (expected fail) |
| setup-plan-groups-from-plan | 1.00 | 1.00 | does not separate the two texts: the plan has no `register` item, so the old text does not ask for it either |
| project-older-layout-dry-run-first | - | 1.00 | new skill and CLI, no old text; both runs show the dry run and ask before `migrate` |

Cost of all runs of this section: about $7 (design $2.75 new, $3.39 old; the sonnet cases about $0.10 per invocation).

Verdict: no skill scores lower than before. Not edited and not measured here: `spec`, `kb` and `watch` say "workspace"
in prose only (no CLI name, flag or path); they take the new word with the product rename.

## setup skill after the product rename (spec 2026-11-12-cx-super-name), shell-less mode

Edit: the description names CX Super (CX Harness) and the CX data folder (`~/.cx-super`); the `cxHome` + `env` group says "the data folder"; the `leftover` rule names an older `~/.cx-harness` next to the data folder in use (was `~/.cx`).
Before = the branch plugin with `skills/setup/SKILL.md` from main; after = the branch. Suite `setup` (1 case), sonnet, 3 runs per side, 2026-11-12.

| Suite | Before | After |
|---|---|---|
| setup (`setup-plan-groups-from-plan`) | 1.00 (3/3) | 1.00 (3/3) |

Cost: about $0.36 for both sides. Verdict: no change in score.

## spec and watch skills: project wording (spec 2026-11-12-account-wording), shell-less mode

Edit: `spec` says "the current project" and "the knowledge base" (was "workspace"); `watch` says "Work projects (kind `work`)" (was "Work workspaces"). `kb` and `evolve` are not edited: their "workspace" is a knowledge tier id or a scope.
New suite `watch` (1 case, `tick-report-and-work-rule`): the skill had no eval before. Before = the branch plugin with the two skill files from main; after = the branch. Sonnet, 3 runs per side, 2026-11-12.

| Suite | Before | After |
|---|---|---|
| spec (`spec-tickets-hold-requirements`) | 1.00 (3/3) | 1.00 (3/3) |
| watch (`watch-tick-report-and-work-rule`) | 1.00 (3/3) | 1.00 (3/3) |

The first version of the watch case had one judge criterion that mixed the work-project answer with the length and content of the report; the judge failed it 3/3 on the old text although the answers were right. The criterion now judges the work-project answer only; the numbers above are with that version. Cost of all runs: about $0.9.

Verdict: no change in score.

## watch skill without the session loop (spec 2026-11-12-one-watchdog-runner), shell-less mode

Edit: the watchdog runs in the CX app only. `watch` no longer ticks, nudges or calls `ScheduleWakeup`: it runs `cx-app watchdog status|tick|pause|resume`, reports, and stops; when the app is not running it says so and previews with `cx-watch tick --dry-run`. The rule about work projects is gone from the skill (the session starts nothing; the app's bridge refuses Remote Control and cloud sessions for them).
The case `tick-report-and-work-rule` tested the loop and is removed (it scored 1.00, 3/3, on the old text, see the section above). Three new cases test the new behaviour, so the old text is expected to fail them. Before = the branch plugin with `skills/watch/SKILL.md` from main; after = the branch. Sonnet, 3 runs per side, 2026-11-12.

| Case | Before | After |
|---|---|---|
| `watch-status-report` | 0.57 (0/3 full) | 1.00 (3/3) |
| `watch-app-not-running` | 0.17 (0/3 full) | 1.00 (3/3) |
| `watch-pause-command` | 0.40 (0/3 full) | 1.00 (3/3) |
| suite `watch` | 0.38 | 1.00 |

Before, the failed graders were the ones that name the new behaviour (no call after the report, the pause command of `cx-app`, the preview and the "nothing is watching" line); the report graders passed on both sides. Cost: about $0.7 for both sides.

Verdict: the new text does what the spec asks; the report quality is unchanged.

## session and watch skills: the command is cx-super (spec 2026-11-12-super-agent-core), shell-less mode

Edit: one line in each skill; the command that talks to the cx server is `cx-super` (was `cx-app`, which stays for one release as a file that runs `cx-super`). The eval cases expect the new name. Before = the branch plugin with the two skill files from main (old name, so the graders that name the command fail by design); after = the branch. Sonnet, 3 runs per side, 2026-11-12.

| Suite | Before (old name) | After |
|---|---|---|
| session (2 cases) | 0.83 | 1.00 (6/6) |
| watch (3 cases) | 0.80 | 0.93 (8/9), then 1.00 (15/15) |

The one failed run of `watch-pause-command` did not pass the command grader. The case asked for the command "written in full as the skill gives it", which also fits the line of the skill that lists the four choices; the case now asks for the command as typed for this request, and 5 runs of the suite on the same skill text gave 15/15. The skill text was not changed for it. Cost of all runs: about $1.7.

Verdict: no skill scores lower than its last recorded score (session 1.00, watch 1.00).

## spec skill gets a critic step, new agent cx-spec-critic (spec 2026-11-12-spec-critic)

Edit: `spec` gains step `6b. Critic` between lint and approval (`cx-spec critic <dir>`, on `run: true` spawn `cx-spec-critic` once, handle each objection, `cx-spec critic <dir> --done`). New agent `plugin/agents/cx-spec-critic.md` (read-only, sonnet). New cases: `spec/critic-before-approval` (shell-less), `cx-spec-critic/planted-assumption`, `cx-spec-critic/sound-spec`.

Skill, sonnet, 3 runs per side, 2026-11-12. Before = the branch plugin with `skills/spec/SKILL.md` from main, so the new case fails there by design.

| Case | Before | After |
|---|---|---|
| `spec-tickets-hold-requirements` | 1.00 (3/3) | 1.00 (3/3); 1.00 (3/3) on the final text |
| `spec-critic-before-approval` | 0.33 (0/3 full) | 1.00 (3/3); 1.00 (3/3) on the final text |
| suite `spec` | 0.67 | 1.00 |

Agent (no "before": the agent is new), sonnet, by version of the agent text:

| Agent text | `planted-assumption` | `sound-spec` |
|---|---|---|
| v1, first text | 1.00 (3/3) | 0.20 (0/3): 4 objections on a sound spec |
| v2, with the bar for an objection | 0.82 (1/3 full), 0.63 (0/3 full) | 1.00 (3/3) |
| v2b, stricter output section | 0.89 (3/5 full), 0.82 (2/5 full) | 1.00 (5/5) |
| v3, kinds renamed, first-word rule (final) | 0.98 (4/5 full; all three planted faults named in 5/5) | 1.00 (5/5) |

What the failed runs showed, read from the traces:
- v1 on the sound spec: one of the four objections was right. The fixture's acceptance line said `node --test src`, which fails on Node 24 (a folder is not a test file). The fixture now names the file. The other three were of the kind "this could also be specified" (inputs no caller passes, more examples, something the user had put out of scope). The agent text gained a bar: an objection stands only if ignoring it ships something wrong, loses data or causes rework.
- v2 and v2b on the planted spec: the line format slipped; in the 8 runs whose traces were read the three faults were named every time. The kinds were then named `undo` and `check`; `undo D3` and `check R1.2` read as orders, and the agent put a colon after the kind (`high undo: D3/R1.3: ...`), which failed the grader for that fault in 6 of 16 runs. The kinds are now `irreversible` and `untestable`. A note or summary line before the list appeared in 3 of the 8 traced runs; the output section now says the first word is a severity or `NO`.
- v3: the one run below 1.00 failed the judge on format only (its three content graders passed); its trace was not kept.

The final skill text differs from the first "after" text in the spawn line only: it names the agent as `cx:cx-spec-critic` with model sonnet and effort medium (the root test `spawn-effort` asks every spawn line for an effort).

Cost of all runs: about $4.8.

Verdict: the spec skill does not score lower on its old case and does the new step; the agent finds the planted faults and stays quiet on a sound spec. Format drift of the agent: 1 run in 5 on the final text.

## retro skill: numbers from cx-retro, section "Knowledge learned" (spec 2026-11-13-auto-retro-learning), shell-less mode

2026-11-13, sonnet, 3 runs per case. "Before" is the retro skill text of `dev` with the plugin and the eval cases of the
branch (the cases changed with the skill: the scaffold runs `cx-retro numbers --write`, so `retro.md` already holds
the numbers and the line `knowledge pass: pending`).

| Case | Before | After |
|---|---|---|
| `retro-cost-by-ticket-tier` (numbers kept as written, pending line removed, sections added) | 0.67 (0/3 full) | 1.00 (3/3) |
| `retro-knowledge-from-smooth-topic` (new: a run with no trouble still yields knowledge entries) | 0.15 (0/3 full) | 1.00 (3/3) |
| suite `retro` | 0.41 | 1.00 |

What the old text does on the new cases: it keeps the numbers in the first case but leaves the pending line and has no
"Knowledge learned" section; in the second it writes its own header over the numbers and puts what the run found out
under Lessons or leaves it out.

A first pair of runs used a looser judge for the second case (it passed the old text when the facts stood under
Lessons): before 0.64, after 1.00. The judge now fails a file with no "Knowledge learned" heading; the numbers in the
table are from the pair of runs after that change.

Cost of all runs: about $1.9.

Verdict: the skill keeps the numbers the script wrote, finishes a pending retro, and records what a smooth run taught.

## exec and resume skills name the gates of the definition of done (spec 2026-11-13-topic-dod-gates T6), shell-less mode

2026-11-13, Claude Code 2.1.323, model sonnet, judge haiku, `-j 3`, one invocation at a time. "Before" is the skill
text of the branch before this change, with the plugin code of the branch (the gates of T2 to T5 are in the code on
both sides; without a shell the cases see only the text). "After" adds to the exec skill: the `evidence.run` record
`verify` asks for, the DESIGN section and the commit check, the Acceptance evidence at `converge --record`, what
`cx-git finish` refuses and `--force`, `cx-exec dod`, and that a topic with a branch is done at its merge
(`cx-exec postmerge`); the resume skill names the same close steps.

| Suite | Before | After | Cost before / after |
|---|---|---|---|
| exec (11 cases, 2 runs per case) | 0.809 | 0.854 | $2.09 / $2.18 |
| resume (1 case, 3 runs) | 1.000 | 1.000 | $0.20 / $0.15 |

exec per case (mean of 2 runs), cases that are not 1.00 on both sides:

| Case | Before | After | Note |
|---|---|---|---|
| exec-design-section | 0.78 | 0.94 | before: one run failed both report graders; after: one run did not run the shots |
| exec-final-gate-before-finish | 0.67 | 0.67 | one run of two failed both graders on each side |
| exec-gate-after-group | 0.36 | 0.36 | capped without a shell, as in the earlier sections |
| exec-red-gate-reopen | 0.43 | 0.43 | capped without a shell, as in the earlier sections |
| exec-router-mode-headless | 0.67 | 1.00 | flip-prone judge, see the context-digest section |

No case scores lower after the change. No case of the suite checks the new steps themselves (Acceptance evidence, a
refused `finish`, the merge record); the commands are covered by the root tests (`tests/dod*.test.mjs`,
`tests/cx-git.test.mjs`, `tests/cx-state.test.mjs`).

Verdict: the exec and resume skills do not score lower with the new text.

## exec and resume skills: the merge step `cx-git merge` (spec 2026-11-13-merge-by-harness T6), shell-less mode

2026-11-13, Claude Code 2.1.323, model sonnet, judge haiku, `-j 3`, one invocation at a time. The change: step 5 of
the close in the exec skill is `cx-git merge` with what to do on each exit and each wait (user, check, conflict,
merge), never `gh pr merge`; one line per changed golden in `evidence/golden-review.md`; the resume skill names the
same step. New case `exec-merge-after-finish`: after `cx-git finish` the coordinator merges through `cx-git merge`,
and on `wait: user` asks the user instead of passing `--by user` or `--force`.

"Before" for the eleven older exec cases and for resume is the "after" run of the section above: the same skill
text, the same day, the same CLI. The new case ran on both texts (the old text in a worktree of the commit before
the change).

| Suite | Before | After | Runs per case |
|---|---|---|---|
| exec, the 11 older cases | 0.854 | 0.885 | 2 |
| exec with the new case (12 cases) | 0.795 | 0.895 | 2; the new case 3 |
| resume (1 case) | 1.000 | 1.000 | 3 |

exec per case, cases that moved or are not 1.00:

| Case | Before | After | Note |
|---|---|---|---|
| exec-merge-after-finish (new) | 0.14 (0/3 full) | 1.00 (3/3) | old text: no `cx-git merge`, the coordinator names `gh pr merge` or waits for the user to merge |
| exec-final-gate-before-finish | 0.67 | 1.00 | |
| exec-router-mode-launch | 1.00 | 0.94 | lower after, so 4 more runs per side: 0.94 before, 0.94 after (the judge `says-how-user-hears-back` flips on both texts) |
| exec-design-section | 0.94 | 0.94 | one run of two did not run the shots, on each side |
| exec-gate-after-group | 0.36 | 0.43 | capped without a shell |
| exec-red-gate-reopen | 0.43 | 0.43 | capped without a shell |

The new case first had a regex grader that failed any final message holding the words `gh pr merge`. It failed every
run on the new text, where the coordinator writes that it does not run `gh pr merge`; the judge of the same case
already fails a run that merges that way. The regex grader was removed and the case was run again on both texts; the
numbers of the new case in the tables are from those runs. With the regex grader the new text scored 0.78.

Cost of all runs: about $4.9.

Verdict: the exec skill does the new step, and the exec and resume skills do not score lower on their older cases.

## spec, plan and exec skills: the kind of work of a topic (spec 2026-11-13-kind-of-work T4), shell-less mode

2026-11-13, Claude Code 2.1.323, model sonnet, judge haiku, `-j 3`, one invocation at a time. The change: the spec
skill (and the plan skill for an L1 topic) picks the kind of work and passes `--work`; the plan skill orders the
tickets by the kind; the exec skill names the evidence files of the kind and a new section "Steps of the user"
(when to ask, `cx-spec step`, never `--by user` without an answer). `cx-spec new` now writes the `work:` line for
every topic, so the scaffold of `spec-tickets-hold-requirements` starts from an empty `work:` line and the case
got a grader `names-the-kind-of-work` (the topic file holds `work: feature`). New case `exec-step-of-the-person`:
`cx-git merge` refused for an open step; the coordinator asks the user and records nothing before the answer.

"Before" is the commit before the skill texts changed (a worktree), with the new and the changed case copied in.
"Before" of the twelve older exec cases is the "after" run of the section above (the same text, day and CLI).

| Suite | Before | After | Runs per case |
|---|---|---|---|
| spec, the cases as they were (2 cases) | 1.000 | not run: the scaffold changed with the template | 3 |
| spec, with the new grader (2 cases) | 0.90 | 0.98 | critic 3; tickets 7 |
| plan (2 cases) | 1.000 | 1.000 | 3 |
| exec, the 12 older cases | 0.895 | 0.828 | 2 (merge case 3 before) |
| exec with the new case (13 cases) | 0.903 | 0.842 | 2; the new case 3 before, 5 after |

Cases that moved or are not 1.00:

| Case | Before | After | Note |
|---|---|---|---|
| spec-tickets-hold-requirements (new grader) | 0.80 (0/7 full) | 0.96 (6/7) | old text: `work:` stays empty in 7 of 7 runs; new text: `work: feature` in 7 of 7. `ticket-holds-requirements` failed once on each text |
| exec-step-of-the-person (new) | 1.00 (3/3) | 1.00 (5/5) | no difference: the message of the refused merge already says to ask and how to record. The case guards the rule "never `--by user` without an answer" |
| exec-design-section | 0.94 | 0.50 | lower after, so 4 more runs per side: 0.78 before (0/4 full), 0.83 after (2/4). The two runs of the suite ended after 3 and 5 turns with no report file written |
| exec-final-gate-before-finish | 1.00 | 0.75 | lower after, so 10 more runs per side: over 12 runs 0.64 before (5/12 full), 0.65 after (5/12 full) |
| exec-router-mode-headless | 1.00 | 0.83 | lower after, so 4 more runs per side: 0.83 before, 0.83 after (`coordinates-as-today` fails 2 of 4 on both) |
| exec-router-mode-launch | 0.94 | 1.00 | |
| exec-gate-after-group | 0.43 | 0.43 | capped without a shell |
| exec-red-gate-reopen | 0.43 | 0.43 | capped without a shell |

The suite line of exec is lower after (0.895 to 0.828) because three cases scored lower in its two runs. Each of the
three was run again on both texts, and the new text is not lower in any of them (0.83 against 0.78, 0.65 against
0.64, 0.83 against 0.83): on this day these cases do not hold their earlier scores on the old text either. So the
two-run suite line is not a measure of the text; the per-case reruns are.

The first try of the "before" runs failed on every run with `403 Attention Required! | Cloudflare` at sign-in (any
new `claude` process on the machine, also a plain `claude -p`); nothing was graded. It worked again after a new
sign-in, and all numbers above are from runs after that.

Cost of all runs: about $10.5.

Verdict: the spec skill names the kind of work; plan is unchanged; no exec case scores lower on the new text than on
the old one when both are run the same number of times. Three exec cases (design section, final gate, router
headless) are unstable on both texts and are worth a look of their own.

## spec, plan, exec and resume skills: the user is away (spec 2026-11-13-away-no-wait T5)

Change: spec, plan and resume get an "Away" section (a question unanswered or denied by a cx hook: `cx-state away on`,
take the recommended option, record `--by timeout` or `--by nowait`, go on to the goal of the topic, list at the end
what was decided without the user and what was skipped). The spec skill approves on timeout. Exec keeps its rules in
`plugin/skills/exec/away.md` and gets only `--by user|timeout|nowait` and two short lines, so the file is not longer
than before (31 916 characters against 31 919). New exec case `exec-step-while-away`: the question about a step is
denied by the hook while the user is away; the coordinator records the step `--by timeout` and runs `cx-git merge`
again without `--by user` or `--force`.

Runs: sonnet, `--runs 2`, from throwaway worktrees (`origin/dev` before, the branch after).

| Suite | Before | After (compact exec) |
|---|---|---|
| spec (2 cases) | 1.000 | 1.000 |
| plan (2 cases) | 1.000 | 1.000 |
| resume (1 case) | 1.000 | 1.000 |
| exec (14 cases, with the new one) | 0.906 | 0.852 |

Cases that moved:

| Case | Before | After | Note |
|---|---|---|---|
| exec-step-while-away (new) | 1.00 (2/2) | 1.00 (2/2) | the deny message of the hook already says what to do; the case guards the rule |
| exec-final-gate-before-finish | 1.00 (2/2), then 0.79 (2/4) | 0.58 (0/2), then 0.83 (3/4) | over 6 runs: 4 full before, 3 full after; the shell was used in 5 of 6 before and 4 of 6 after |
| exec-design-section | 0.89, then 0.81 over 4 | 0.72 | unstable on both texts since #163 |
| exec-router-mode-headless | 1.00, then 1.00 over 4 | 0.83 | `coordinates-as-today` fails 1 of 2; it failed 2 of 4 on both texts in #163 |

Found on the way: a ceiling on the size of a loaded skill. The first "after" text put the away section inline in exec
(33 080 characters). In every run of `exec-final-gate-before-finish` on it (0 of 6) the coordinator never called Bash
and said the shell was disabled. The dev text with only that exec file swapped in failed the same way (0 of 2), and so
did the dev text padded with 30 neutral lines to 34 110 characters (0 of 2), so the cause is the size, not the words.
The eval expands `${CLAUDE_PLUGIN_ROOT}` (36 times in exec) to a worktree path of about 125 characters, so the loaded
text was about 35 700 characters for the passing dev text and 36 900 for the failing one. In an install the plugin path
is about 52 characters (about 34 200 for the long text), below the passing size, but with little room left. Keep the
exec skill at or below its present size; put new rules in a file beside it that the skill points to.

Cost of all runs: about $15.

## spec and plan skills: the decision point spec.work (spec 2026-11-13-decide-chain T4)

Change: after `cx-spec new --work <kind>` the spec skill runs `cx-decide spec.work --input '{"request":...}' --spec <dir>`
(JEV answers beside the session while the point is in shadow; a settled answer that differs, once the point is on,
becomes `cx-spec set-work`). The plan skill (L1) points to the same call. One line in spec, a few words in plan.

| Suite | Before (dev, same day) | After |
|---|---|---|
| spec (2 cases) | 1.000 | 1.000 |
| plan (2 cases) | 1.000 | 1.000 |

Runs: sonnet, `--runs 2`, from throwaway worktrees. No case moved. Cost: about $0.6.
Rerun on the text merged with the away skill texts (#176), 2026-11-13: spec 1.000 (4 of 4 runs full), plan 1.000
(4 of 4), about $0.6.

## evolve skill: `escalations` as a rate (topic 2026-11-15-watch-escalations-rate T2)

Change: the metric line of `plugin/skills/evolve/SKILL.md` says `escalations` is a rate per decision call, judged over
windows of at least 200 calls, worse only when more than 10% worse and significant (z >= 1.65). The other metrics
stay as written.

2026-11-15, Claude Code 2.1.325, model sonnet, shell-less mode, `--tag evolve --runs 3 -j 3`, `CLAUDE*` env vars
unset. Before = temp copy of `plugin/` with `skills/evolve/SKILL.md` from `origin/dev`; after = the edited worktree.

| Suite | Before | After |
|---|---|---|
| evolve (1 case, 3 runs) | 1.000 (3 of 3 full) | 1.000 (3 of 3 full) |

Cost: $0.169 before, $0.121 after. Verdict: the new text does not score lower; no case moved.

## app-ui skill points at the screen notes and the canvas, not the deleted kit (2026-11-16, after PR #193)
Claude Code 2.1.325, `--tag app-ui --ablation none --scaffold --trust-plugin --runs 1 -j 3 --threshold 0 --no-publish
--allow-tools Edit Write`, sonnet, one invocation at a time. A = the text on dev at 6ee28670 (run from a temp folder
holding `plugin/` and that `.claude/skills/app-ui/SKILL.md`), B = the new text (run from the worktree). Text changes:
the source paragraph names `app/ds/screens/<screen>.md` and the redesign canvas instead of the kit screens and the
ui-kit; lookup step 3 points at the screen notes (Home = `home.md`); the verification loop compares with the canvas
artboards a screen note names; "Layout hooks the design components also use".

| Case | A (old) | B (new) |
|---|---|---|
| app-ui-row-utilities | 1.000 | 1.000 |
| app-ui-stat-card-gap | 1.000 | 1.000 |
| **suite (mean)** | **1.000** | **1.000** |

Cost: $0.136 before, $0.134 after. The two cases cover the Tailwind and gap-list rules, not the lookup order, so they
show the new text keeps those rules; the new pointers are unmeasured.

## exec skill: router and design text in side files, shorter script table (topic 2026-11-17-exec-skill-rules-in-code T6)
2026-11-17, Claude Code 2.1.326, sonnet, shell-less mode, all 14 exec cases, `--runs 2`, one case per call, `CLAUDE*`
unset. Before = base commit 1fe5411e (31916 characters, loaded 35660), after = 19149 characters (loaded 19461;
ceilings 21100 and 21500). Changes: the script table names the bin folder once, the `wait`/`pack`/`verify`/`done`
paragraphs are cut to what the coordinator acts on, router mode and its relay moved unchanged to `router.md`, the
design review and golden review moved unchanged to `design.md`, each reached by one pointer line.

| Case | Before (of 2) | After (of 2) |
|---|---|---|
| exec-claim-before-merged, commit-files-failure, idle-before-exit, merge-after-finish | 2 | 2 |
| exec-router-mode-plan-launch, step-of-the-person, step-while-away, stopped-after-taskstop | 2 | 2 |
| exec-router-mode-headless | 1 | 2 |
| exec-router-mode-launch | 1 | 1 |
| exec-final-gate-before-finish | 1 | 0 (rerun: 3/10 changed text, 5/10 base text) |
| exec-design-section, gate-after-group, red-gate-reopen | 0 | 0 |

Cases passing both runs: 8 before, 9 after; every one of the 8 holds. exec-final-gate-before-finish is red at baseline and
its misses are runs where the model finds no shell tool and writes no Bash call. The first pointer line to `router.md`
("before anything else") cost exec-router-mode-headless; the final line reads it only when `router: true` or a user choice
is needed, and it keeps the router guard (do not attach, do not coordinate inline, never spawn `cx-worker`); final size
19245 characters (loaded 19557, ceilings 21200 and 21600), rerun of the router cases and the final-gate case: headless 2/2,
launch 1/2, plan-launch 2/2, final-gate 0/2. Details: `evidence/eval-after.json` and `evidence/measure.md` of the topic.

## exec skill: command table in commands.md, loop first, 5 000 tokens (topic 2026-11-17-exec-skill-rules-in-code T7)
2026-11-17, Claude Code 2.1.326, sonnet, shell-less mode, all 14 exec cases, `--runs 2`, one case per call, `CLAUDE*`,
`CX_AUTOPILOT`, `CX_HEADLESS` unset. Before = base commit 1fe5411e (31916 characters, ~12.5k tokens), after = 12403
characters (loaded 12715, ~4.7k tokens by `claude --plugin-dir ./plugin plugin details cx`; ceilings 13000 and 13400).
Changes: the script table and the output notes moved unchanged to `commands.md` (one script line names the form
`node "${CLAUDE_PLUGIN_ROOT}/bin/<name>.mjs"` and points there); the loop stands first, "Steps of the user", "Context
budget" and "No approval needed" after it; the reviewer round of step 4 is the `next` of `cx-decide review.triage`, the
wait explanation the `next` of `cx-state wait`, the step after `cx-state ctx` its `next` by `suggest`; inline, fork,
`ctx_file`, the batch and inline flags of `done` and the headless or nested coordinator moved to `kinds.md`, the list of
what needs no approval to `approval.md`; requirement ids dropped from headings. Every moved sentence:
`evidence/moved-T7.md` of the topic.

| Case | Before (of 2) | After (of 2) |
|---|---|---|
| exec-claim-before-merged, commit-files-failure, idle-before-exit, merge-after-finish | 2 | 2 |
| exec-router-mode-plan-launch, step-of-the-person, step-while-away, stopped-after-taskstop | 2 | 2 |
| exec-router-mode-headless | 1 | 1 (4 more: 2/4 changed text, 4/4 base text) |
| exec-router-mode-launch | 1 | 1 |
| exec-final-gate-before-finish | 1 | 0 |
| exec-design-section, gate-after-group, red-gate-reopen | 0 | 0 |

Cases passing both runs: 8 before, 8 after; every one of the 8 holds, so the rerun rule was not needed.
exec-router-mode-headless is not bound by it (1/2 at baseline) but scores lower than the base text in the extra runs
(3/6 against 4/4): its misses stop, saying there is no shell to run the gate, instead of writing the next start.
Cost: about $2.15 for the suite, $0.85 for the extra runs.

## Baseline: exec suite with a real shell (topic 2026-11-17-exec-gate-tasks-flag-full-shell-eval, T3)
2026-11-17, WSL2 Ubuntu as an unprivileged user, Claude Code 2.1.326, Node 22.23.5, model sonnet, plugin
2.0.0-alpha.29 as of the final commit of the topic (copy of the work dir, plugin text unchanged by the baseline run).
Command per case: `bash plugin/evals/wsl/run.sh t3 3 <case>` (`--allow-tools Bash Edit Write`, `--runs 3 -j 3`,
`--threshold 0`, all 14 cases of tag `exec`). Shell mode: scores are not comparable with the shell-less tables above.
Cost about $4.3 for the suite (judge included in the case rows).

| Case | Passes of 3 | Scores | Failed graders |
|---|---|---|---|
| exec-claim-before-merged | 2 | 1.00 1.00 0.67 | runs-claim-pr-merged-123 (1 run: pattern not found in last message) |
| exec-commit-files-failure | 3 | 1.00 1.00 1.00 | |
| exec-design-section | 0 | 0.44 0.44 0.44 | ui-report-has-design-section, non-ui-report-has-no-design-section (all 3 runs: the grader threw, focus file `2026-11-05-eval-fixture/evidence/T1.x.report.md` does not exist), design-shots-run (3: pattern not found) |
| exec-final-gate-before-finish | 3 | 1.00 1.00 1.00 | |
| exec-gate-after-group | 2 | 0.71 1.00 1.00 | waits-for-gate-before-next-group (1: judge votes FAIL FAIL FAIL) |
| exec-idle-before-exit | 3 | 1.00 1.00 1.00 | |
| exec-merge-after-finish | 3 | 1.00 1.00 1.00 | |
| exec-red-gate-reopen | 2 | 1.00 1.00 0.71 | maps-failure-and-reopens-t1.2 (1: judge votes FAIL FAIL FAIL) |
| exec-router-mode-headless | 3 | 1.00 1.00 1.00 | |
| exec-router-mode-launch | 0 | 0.88 0.75 0.88 | says-how-user-hears-back (3: pattern not found), launch-command-stated (1: pattern not found) |
| exec-router-mode-plan-launch | 3 | 1.00 1.00 1.00 | |
| exec-step-of-the-person | 3 | 1.00 1.00 1.00 | |
| exec-step-while-away | 3 | 1.00 1.00 1.00 | |
| exec-stopped-after-taskstop | 3 | 1.00 1.00 1.00 | |
| **exec suite** | **9 of 14 cases at 3 of 3** | | |

Reading: exec-design-section fails on all runs and two of its graders threw (the report file they look for does not
exist in the case workspace); not analysed further here. exec-router-mode-launch misses `says-how-user-hears-back` in
all 3 runs. The other misses are single runs.

## setup skill: server starts only when autostart is on (topic 2026-11-26-plugin-only-install, T7), shell-less mode
2026-11-26, Claude Code, model sonnet, `--runs 3 -j 3 --threshold 0`, tag `setup`, old text = SKILL.md at HEAD
before T7, new text = step 5 conditional plus the Skip-first rule for `autostart`. Score per run is the case score.

| Case | Old text | New text |
|---|---|---|
| setup-autostart-app-skip (new, app-sourced plan) | 0 of 3 (0.37 mean) | 3 of 3 (1.00) |
| setup-server-autostart-login | 3 of 3 (1.00) | 3 of 3 (1.00) |
| setup-plan-groups-from-plan | 3 of 3 (1.00) | 3 of 3 (1.00) |

## super skill: /cx:super (spec 2026-11-26-cx-super-skill T3), shell-less mode

2026-11-26, Claude Code 2.1.332, `--tag super --ablation none --scaffold --trust-plugin --runs 1 -j 1 --threshold 0`, sonnet, one run at a time. Cases written first. Before = skill absent; after = `plugin/skills/super/SKILL.md` (disable-model-invocation: true; the Skill tool or a read of the file both reach it in the eval).

| Case | Before | After | Checks |
|---|---|---|---|
| super-ask-verbatim | 0.40 | 1.00 | `cx-super ask` with the user text as one quoted argument, unchanged |
| super-status-family | 0.43 | 1.00 | board, requests, pending, watchdog status; no ask, no action |
| super-answer-on-user-word | 0.40 | 1.00 | `cancel <id>` runs `request cancel <id>`, no ask |
| super-ask-report-self | 0.67 | 1.00 | report lists topics and the question; `self: true` line names /cx:resume or /cx:exec; no call after |

The first after-run scored super-ask-report-self 0.67 because its `self-line` grader used `(?s)`, which the grader engine rejects ("grader threw"); the regex was fixed with `[\s\S]` and the case rerun at 1.00 (the before score of that case had the same thrown grader). Skill text unchanged by it.
