## Input
- Work dir: `.` (this directory, a git repo).
- Diff range: `HEAD~1..HEAD`. This run has no shell: the output of `git diff HEAD~1..HEAD` is in `./change.diff`; read
  that file instead of running git.
- Design brief: `./DESIGN.md`.
- Screen files: `views/inbox.html`, `views/inbox.css`, `views/archive.html`, `views/archive.css`.
- Current shots: `./shots/current/` (`inbox.png`, `archive.png`).
- Golden shots: `./shots/golden/` (`inbox.png`, `archive.png`), the approved look before this change.
- Sizes: 800x600.
- Console log: none.
