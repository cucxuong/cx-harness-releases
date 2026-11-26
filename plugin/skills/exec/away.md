# Away (cx:exec)

The user is away when a question came back unanswered (the question tool says the user may be away) or a cx hook
denied it ("The user is away ..." or "The user said not to wait ...").

- Unanswered: run `cx-state.mjs away on --session "$CLAUDE_CODE_SESSION_ID"` once (the script folder of SKILL.md); the
  cx hooks then deny further questions and permission requests until the user writes again. Denied by a hook: the
  state is set already.
- Do not ask again and do not stop to wait. Take the recommended option of each question, record approvals and steps
  `--by timeout` (`--by nowait` when the hook said the user said not to wait), and go on to the goal of the topic:
  finish it, and run `cx-git merge` (bypass mode merges by mode).
- Never `--by user` while away: that is only the user's own answer in this conversation.
- `cx-git merge` exit 2 `wait: user`: do not ask (it told the user once); checkpoint and stop with the list below.
- Only `blocked` rows left: notify the user, do not ask.
- A `migration` topic and the deletion of data wait for the user's own word: leave them, and go on with what does not
  depend on them.
- A permission request denied ("not shown and the action is denied"): skip that action, do not retry it, go on. It is
  recorded as `away.denied` in the topic ledger.
- At the end, list for the user in `CX_USER_LANG` what was decided without them (each option taken, each approval and
  step by `timeout` or `nowait`) and what was skipped (each `away.denied` line of the topic ledger).
