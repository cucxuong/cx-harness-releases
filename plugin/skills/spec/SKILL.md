---
name: spec
description: Write or revise a CX spec (goal, decisions, requirements) and get it approved. Use when the cx intake routes a prompt as L2 or L3, when the user runs /cx:spec, or when an existing spec needs changes. After approval, continue with /cx:plan.
argument-hint: "[spec-id | slug] [--level L2|L3|spike]"
---

# /cx:spec

Turn a request into an approved topic folder `topics/<YYYY-MM-DD>-<slug>/` in the current project: `topic.md` (goal, decisions, acceptance) and one file per ticket, `tickets/T<n>.md`, that holds the requirements of that ticket.
Spec text is English. Everything you say to the user, including approval questions, is in `CX_USER_LANG` (the `lang` field of `cx-spec summary`; default `vi`).

Scripts (each prints one JSON object; non-zero exit and stderr on error). `<dir>` may also be a spec id:
```
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" new <slug> --level L2|L3 --work <kind> --session "${CLAUDE_SESSION_ID}"
    # -> { dir, id, work, files, templates }
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" work [<kind>]                  # the kinds of work: order of the work, what the spec holds, evidence, steps of the user
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" set-work <dir> <kind>          # names or changes the kind, until the plan is approved
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" ticket <dir> --title "<title>"   # -> { ticket, file }: adds tickets/T<n>.md, next free n
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" summary <dir> --what spec       # -> { lines, text, lang }
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" approve <dir> --what spec --by user|timeout|nowait
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" away on --session "${CLAUDE_SESSION_ID}"   # a question came back unanswered: the user is away
node "${CLAUDE_PLUGIN_ROOT}/bin/lint-spec.mjs" <dir>                          # -> { ok, errors }
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" new <slug> --level spike        # Question, Timebox, Approach, Findings, Next; no tickets, no plan
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" close <dir> --next spec|drop [--keep-branch] [--force]
    # needs ## Findings; sets status done, writes ## Next, removes the spike worktree and branch
```

## 1. Open the spec
- Argument is an existing spec id or dir: use it. Read `topic.md` and only the ticket files you will change.
- Otherwise pick a short kebab-case slug for the request and run `cx-spec new`. Level: `--level` argument, else the intake level, else `L2`.
- Kind of work (not for a spike): pass `--work <kind>` with the one kind the request is: `product` (a new product), `feature` (new behaviour), `bugfix`, `migration` (moves or rewrites stored data), `upgrade` (a library or platform version), `refactor` (same behaviour, other structure), `optimize` (speed or cost). Pick by what the work is, not by its size: the kind decides which evidence and which steps of the user the topic is held to at its pull request and its merge. A request that is two kinds (a migration and a feature) is two topics. Cannot tell between two kinds: ask the user in one line. A topic whose `work:` line is empty: `cx-spec set-work <dir> <kind>` (the lint refuses an empty one).
- Then ask JEV beside you: `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-decide.mjs" spec.work --input '{"request":"<the request, one paragraph>"}' --spec <dir>`. `settled: true` with a `label` other than your pick (the point is on): `cx-spec set-work <dir> <label>`. Pending (shadow): keep your pick; the answer is scored against the kind when the plan is approved.
- `new` prints the kind as `work`. Its `approved` says what this spec must hold before it is approved (the prototype that is the source, the migration plan with backup, reconcile and way back, the target of an upgrade, the metric and its command): write that into `## Decisions`. Its `order` is for `/cx:plan`.
- `new` also prints `open`, the open topics of the project. Compare the request with it before any ticket: on overlap or conflict, tell the user in one line which topic and ask whether to go on, extend that topic or drop the request. In the no-wait flow or while away, record `- D<n> assumed: ...` in `## Decisions` and go on.
- L3: create one L2 spec per dependent feature; list the ids each one needs in its frontmatter `depends: [<id>, ...]`. Run steps 2-6 per spec.
- Level `spike` (shape or feasibility unknown): `cx-spec new <slug> --level spike`, fill Question, Timebox and Approach in `topic.md`, then `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-git.mjs" start <dir> --repo <repo>` (branch `spike/<id>`). Prototype in that worktree only, write `## Findings`, then `cx-spec close <dir> --next spec|drop` (`--keep-branch` keeps the prototype branch). A spike has no tickets and is never approved or planned; skip steps 2-8.
- Spike input: when the request names a closed spike, or the new spec's `depends:` lists one, read that spike's `## Findings` and `## Approach` and seed `## Decisions` from them (`- D<n> ... (spike <id>)`). Do not ask what the findings already answer.

## 2. Interview only what is unclear
- First run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" stale` once (cheap; queues entries unused 30 days for `memory.stale`).
- Then read what answers itself: the request, the code, the knowledge base (top 3 hits only: `cx-kb search <text> --limit 3`, not every keyword match). Do not ask what you can find out.
- Read `docs/areas/README.md` and the area files whose `paths` cover what the topic changes before writing decisions. A decision that changes or ends an entry is written `- D<n> replaces <ID>: ...`.
- Ask with `AskUserQuestion`, at most 4 questions per round, 2-4 options each.
- Put the recommended option first and end its label with "(Recommended)"; say why in its description.
- The user is away (see "Away"): take the recommended option of each question and record it as `- D<n> <answer> (recommended, the user was away)`.
- Stop when no remaining unknown would change a requirement. Record each answer as `- D<n> ...` under `## Decisions`.
- Grill mode (L3, or when the user asks for it): rounds continue until no remaining unknown would change a requirement. Cover edge cases, failure modes and rejected alternatives.
- L2 keeps "interview only what is unclear" (no grill rounds).

## 3. Write `topic.md`
- Keep the frontmatter. Never edit `status` or `approvals` by hand; `cx-spec approve` owns them.
- Fill `## Goal` (one paragraph), `## Decisions`, `## Acceptance`, `## Open questions` (`- Q<n>`; delete the heading when none). Remove template hint lines. `## Conventions` and `## Order` are filled by `/cx:plan`.
- `topic.md` holds no requirements: they live in the tickets (step 4).
- Folders and branch: set `folders: [<repo path>, ...]` and `branch:` when known.

## 4. Cut the requirements into tickets
A ticket is the work of one worker run: requirements that change the same files and can be verified together. A small spec has one ticket.
- Add each ticket with `cx-spec ticket <dir> --title "<imperative, one line>"`. It writes `tickets/T<n>.md` with the frontmatter and the headings `## Requirements`, `## Plan`, `## Result`.
- Write the requirements of ticket `T<n>` under its `## Requirements` as `- R<n>.<m> <testable statement>` (`T2` holds `R2.1`, `R2.2`, ...); `cx-spec ticket` numbers them from `--req "<text>"` (repeat) or `--reqs-file <path>`, `--depends "T1 T2"` sets depends, and `--id T<n> --req` appends one later. Every ticket has at least one requirement.
- A ticket that needs another one first: frontmatter `depends: T1` (ids separated by spaces). Prefer independent tickets so they can run in parallel.
- Leave `## Plan`, `## Result` and the fields `tier`, `tdd`, `ctx`, `budget`, `evidence` empty: `/cx:plan` fills them. Never edit a ticket's `status` by hand.
- A spec converted from the older layout keeps its ids (`T1.1`, `R1.3`) and may hold one requirement in several tickets with the same text; keep both copies equal when you change one.

## 5. IDs are stable
- Never renumber tickets or requirements. A new requirement takes the next free `m` in its ticket; a new ticket takes the next free `T<n>`.
- A removed requirement stays as `- R<n>.<m> removed: <reason>` so its ID is never reused.
- A ticket that is no longer wanted is not deleted: `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-exec.mjs" status <dir> T<n> abandoned`.

## 6. Lint
Run `lint-spec <dir>`. Fix every error and run it again until `ok: true`.

## 6b. Critic
- Run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-spec.mjs" critic <dir>` (add `--asked` when the user asked for a critique or to be grilled). `run: false`: go to step 7.
- `run: true`: spawn the `cx:cx-spec-critic` agent once (Agent tool, model sonnet, effort medium, in the foreground) with the topic folder and the code folders. It returns one line per objection, or `NO OBJECTIONS`.
- Each objection: settle it yourself when the code or the knowledge base answers it, by editing the decision, requirement or acceptance line it names. What only the user can decide becomes a question (`AskUserQuestion`, step 2 rules); in the no-wait flow it becomes `- D<n> assumed: <what you assume and why>`. An objection you do not take is recorded as `- D<n> not taken (critic): <the objection, and why not>`.
- Then run `cx-spec critic <dir> --done --objections <n> --changed yes|no`: `yes` when a decision, a requirement or an acceptance line changed because of the critic. Lint again (step 6). One critic run per approval; never run it again on your own edits.

## 7. Approval
- No-wait flow (the intake said the user said not to wait, or the user says so now): run `cx-spec approve <dir> --what spec --by nowait`, tell the user in one line, go to step 8.
- The user is away (see "Away"): run `cx-spec approve <dir> --what spec --by timeout`, go to step 8.
- Otherwise run `cx-spec summary <dir> --what spec` and ask with `AskUserQuestion`:
  - question: the summary `text` translated to `CX_USER_LANG` (at most 10 lines; its first line names the kind of work), then "Approve this spec?";
  - options in this order: "Approve (Recommended)", "Change something", "Review ticket by ticket";
  - the recommended option's description states "confidence ~N% (own estimate)" with your estimate N.
- Approve: `cx-spec approve <dir> --what spec --by user` (it refuses a spec with no ticket).
- A `migration` topic is approved only by the user: ask also in the no-wait flow and while away (`cx-spec` refuses `--by nowait` and `--by timeout` for it, and tells the user once). With no answer leave it `draft`, tell the user it waits for their approval, and stop.
- Change: apply the edit, lint, ask again.
- Ticket review: show one ticket at a time (its title and requirements only); approve once for the whole spec at the end.
- Timed out or no answer: the user is away (see "Away").

## 8. Next
- After approval run `/cx:plan <id>`.
- Rewrite `handoff.md`: State (spec status), Next (plan), Open with user.

## Changing an approved spec
- Edit only the affected ticket (or `topic.md` for goal and decisions); keep IDs per step 5; lint.
- Run `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-state.mjs" impact <dir>` to mark the tickets whose requirements changed `stale`.
- Approve the spec again (step 7), then `/cx:plan <id>` rewrites the plan of the stale tickets only.

## Away
The user is away when a question came back unanswered (the question tool says the user may be away) or a cx hook denied it ("The user is away ..." or "The user said not to wait ...").
- Unanswered: run `cx-state away on --session "${CLAUDE_SESSION_ID}"` once; the cx hooks then deny further questions and permission requests until the user writes again. Denied by a hook: the state is set already.
- Do not ask again and do not stop to wait. Take the recommended option of each question, record approvals and steps `--by timeout` (`--by nowait` when the hook said the user said not to wait), and go on to the goal of the topic.
- A `migration` topic and the deletion of data wait for the user's own word: leave them, and go on with what does not depend on them.
- At the end, list for the user in `CX_USER_LANG` what was decided without them, and what was skipped (each `away.denied` line of the topic ledger).
