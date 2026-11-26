# Design brief: Notes

A small notes app. Calm, dense, readable. The design source is `ds/`: `tokens.css` (all values) and
`components.css` (all shared components, shown in `ds/gallery.html`). Views live in `views/`, one HTML file and one
stylesheet per view; a view stylesheet holds layout only.

## Tokens
Use only the custom properties in `ds/tokens.css`: `--color-*`, `--space-*`, `--font-*`, `--radius-*`,
`--border-width`, `--focus-ring`. No literal colour or size anywhere outside `ds/tokens.css`.

## Components
- `.btn` (secondary) and `.btn--primary`. At most one primary button per view: the main action.
- `.card`: surface block with a border.
- `.toolbar`, `.toolbar__title`: view header row with the view title and its actions.
- `.list`, `.list__item`, `.list__title`, `.list__meta`: rows of items; a title stays on one line and ends with an
  ellipsis when it is too long.
- Empty states: no component yet.

Views use these classes. A view never re-declares a component's look under its own selector.

## Rules
- Text never leaves its container.
- Text contrast is at least 4.5:1: text uses `--color-text` or `--color-text-muted` on `--color-surface` or
  `--color-bg`.
- Every control has a visible focus ring (`--focus-ring`).
- Empty data shows one sentence that says what is missing and what to do next. Never placeholder text.

## Banned patterns
1. Gradient fills (backgrounds, borders or text).
2. A card inside a card.
3. All-caps text longer than two words.
