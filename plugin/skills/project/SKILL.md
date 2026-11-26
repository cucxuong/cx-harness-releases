---
name: project
description: Use when the user runs /cx:project or asks to list, switch, create, import or remove a CX project, to add a folder to a project, or to say where a folder is on this machine.
---

# Projects

A project is a group of folders (code directories) that share one set of work data. It lives inside the data folder at `projects/<name>/`. A folder is known by name; where it is on disk is stored per machine.

Wraps `cx-project`. Run as `node "${CLAUDE_PLUGIN_ROOT}/bin/cx-project.mjs" <cmd> ...`. Output is one JSON object.

## Current session id
Claude Code exports `CLAUDE_CODE_SESSION_ID` in the Bash tool environment. Read it:
`echo "$CLAUDE_CODE_SESSION_ID"` (Bash) or `$env:CLAUDE_CODE_SESSION_ID` (PowerShell).
If it is empty, ask the user for the session id (AskUserQuestion). Never invent one. Commands that need no session still work without it.

## Commands
| Intent | Command |
|---|---|
| List | `cx-project.mjs list` -> `{ projects: [{ name, path, default, folders: [{ name, group, path }] }] }` (`path: null` = folder not linked on this machine) |
| Current | `cx-project.mjs current --session <id>` -> `{ name, path, via, ambiguous }` (via: cwd, session, default) |
| Switch this session | `cx-project.mjs use <name> --session <id>` |
| Create | `cx-project.mjs new <name> [--template t] [--kind home\|work] [--account id]` (always at `<data folder>/projects/<name>`) |
| Add folder | `cx-project.mjs add-folder [<dir>] [--name n] [--group g] [--project p]` (default dir: cwd) |
| Folders of a project | `cx-project.mjs folder [--project p]` |
| Link a folder on this machine | `cx-project.mjs folder <name> --path <dir> [--project p]` |
| Remove | `cx-project.mjs rm <name>` (the project moves to `<data folder>/trash/`; nothing is deleted) |
| Bring in a folder of the older layout | `cx-project.mjs import <path> [--name n] [--dry-run] [--copy]` |
| Move the workspaces of the older layout in | `cx-project.mjs migrate [--dry-run] [--copy]` |

## Steps
1. No argument from the user: run `list`, then `current --session <id>`; show names, which is default, which is current and why (`via`), and any folder that is not linked here.
2. `use`: confirm the name exists in `list`; pass the session id. Note: a project whose folder holds the cwd still wins over the session choice (`via: cwd`); tell the user when `current` after `use` shows `via: cwd`.
3. `new`: ask only for the name when it is missing. Report the path.
4. `add-folder`: run from inside the code directory, or pass its path.
5. A command that stops with `folder not linked` names the folder: ask the user where it is on this machine, then run `folder <name> --path <dir>`.
6. `list` or `current` says the data folder still lists workspaces the older way: run `migrate --dry-run`, show the user what would move (from, to, rename or copy) and what is skipped, and run `migrate` only after the user agrees. Close other sessions and terminals that have those folders open first. A backup is taken; `cx-evolve revert <backup id>` moves everything back.
7. Errors arrive on stderr with exit code 1 (`cx-project: ...`). Relay the message and fix the cause; do not retry blindly.

## Rules
- Reply in `CX_USER_LANG`, a few lines.
- Ask before `rm`, `import` and `migrate`: they move folders.
- Never run `migrate` or `import` without showing the `--dry-run` result first.
