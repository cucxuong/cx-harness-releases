---
name: kb
description: Use when starting non-trivial work (search for existing knowledge) or after learning a reusable lesson, fact, rule or pattern (add it). Wraps cx-kb over the project, group, workspace and global knowledge tiers.
---

# Knowledge base

## Search first
Before planning or fixing something non-trivial, search:
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" search "<keywords>" [--stack node,react] [--paths src/api]`
Each hit has a `ref` (`p:K7`, `grp:K2`, `w:K12`, `g:K3`). When a hit helped: `cx-kb.mjs hit <ref>`. Lower tiers (project) are more specific and win on conflict.

## Add
Add only what a future session would otherwise relearn: a non-obvious cause, a project fact, a rule, a pattern. Not task status, not secrets, not user preferences (native memory holds those).
`node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" add --title "<short>" --body "<1-5 lines>" --type lesson|fact|rule|pattern --tier project|group|workspace|global [--stack a,b] [--paths a,b] [--source <spec-id>] [--applies-when "<one line: when this holds>"] [--evidence <ledger event ids>] [--model <m>] [--model-tier <t>]`
Several entries: `add --file <entries.json>` (a JSON array of the same fields).
`--tier` is where the entry is stored; `--model-tier` is the worker tier that produced it. Search hits print `applies_when`; check it before acting on a hit.
A `convention` entry may carry `triggers: [..]` in its front matter: `/pattern/flags` is a regex, anything else a case-insensitive substring of the normalized error or call signature (regexes over 200 chars or with nested quantifiers count as substrings); a matching tool error injects the body once per agent, and packs leave triggered conventions out.
Pick the lowest tier that fits. Never put customer names or identifiers above the project/group tier.

Also: `list [--tier t]`, `index [--tier t]` (rebuilds INDEX.md).
