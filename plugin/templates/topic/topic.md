---
id: {{id}}
title: {{title}}
level: {{level}}
work: {{work}}
status: draft
created: {{created}}
project: {{project}}
folders: []
branch:
depends: []
approvals: []
---

# {{title}}

## Goal
One paragraph: what changes, for whom, and why.

## Decisions
Interview answers and choices, one per line as `- D<n> ...`.

## Conventions
Code repo, branch, test command, commit message format.
<!-- Optional evidence keys (one per line, uncomment and adapt):
- test-affected: npx vitest related --run {files} && npx tsc --noEmit --incremental
- test-full: npm test
- e2e: npx playwright test {specs}
- e2e-map: app/e2e/e2e-map.json
-->

## Acceptance
Observable checks that prove the goal, one per line.

## Order
Which tickets run first, which run in parallel.

## Open questions
`- Q<n> ...` for anything still unclear; remove the heading when none.
