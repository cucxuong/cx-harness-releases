---
name: learn
description: Use when the user runs /cx:learn or asks to learn a topic from videos (YouTube talks, tutorials, demos). Searches and ranks videos or takes the given URLs, spawns one cx-video-watcher subagent per video, merges their notes into topic.md and adds reusable lessons and facts to cx-kb with URL + timestamp sources.
argument-hint: "<topic> [--videos N] [--rewatch] | <url> [<url>...] [--topic <name>] [--rewatch]"
---

# Learn from videos

On demand only (D1). You coordinate: watchers watch, you merge. Never read video frames, storyboard grids or transcripts yourself; read only watcher reports and `notes.md` files (D7). Files are English (D8); everything you say to the user is in `CX_USER_LANG` (default `vi`).

```
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-setup.mjs" plan                       # field `root`: the data root
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-video.mjs" search "<topic>" [--limit N]  # results[]: id,url,title,channel,duration,view_count,upload_date,subtitles
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" search "<keywords>" --limit 5
node "${CLAUDE_PLUGIN_ROOT}/bin/cx-kb.mjs" add --title "<t>" --body "<b>" --type lesson|fact --tier global --source "<url>@<mm:ss>"
```

## 1. Arguments
- `--videos N`: how many videos to watch, default 3. URLs given: all of them.
- `--rewatch` (or the word `rewatch`): watch videos again even when their id is in `index.json`; works for topic and URL runs. The new notes replace the old `notes.md` and the `index.json` entry.
- Video id of a URL: `v=` of a watch URL, the path of `youtu.be/<id>`, `/shorts/<id>`, `/live/<id>`.
- Topic, one fixed rule, resolved before any watcher starts:
  1. `--topic <name>`, else the non-URL text of the arguments (without flags), when not empty;
  2. else (URLs only): `cx-video search "<first URL's video id>" --limit 1` (Bash timeout 180000); when `results[0].id` equals that id, its `title`;
  3. else `misc`.
- Slug: topic lowercased, every run of characters outside `a-z0-9` replaced by `-`, trimmed of `-`, at most 60 chars; empty slug: `misc`.
- Learn dir: `<root>/learn/<slug>/` (`root` from `cx-setup plan`). Create `videos/` under it when missing.
- Read `<learn dir>/index.json` when it exists: `{videos: [{id, url, title, watched_at, frames_kept, gemini}]}`. Its ids are already watched. Slug, learn dir and this check are settled before step 3.

## 2. Pick videos (R0.7)
URLs given: use them in order. Skip ids already in `index.json` (say so) unless `--rewatch`.

Topic only: `cx-video search "<topic>" --limit <max(10, 4*N)>` (Bash timeout 180000). Drop:
- Shorts: `duration` under 90 s or a `/shorts/` URL;
- ids already in `index.json` (unless `--rewatch`);
- duplicates: the same id, or a near-same title from the same channel (re-upload, mirror).

Rank the rest by, in this order of weight:
1. relevance: the title and channel are about the topic itself, not a passing mention;
2. depth: 5-40 min preferred; under 3 min or over 90 min ranks low;
3. recency: newer `upload_date` ranks higher, strongly so for fast-moving tools;
4. popularity: `view_count` (log scale, a tie-breaker between similar videos);
5. channel: the tool's official channel or a known practitioner first; at most 2 videos per channel unless there are not enough others;
6. subtitles: `manual` before `auto` before `none` (tie-break only).

Take the top N. No result left: tell the user and stop.

Announce the picks (title, channel, duration, one-word reason; URL runs: the ids, and which were skipped as already watched) and go on. No approval wait: running `/cx:learn` is the user's consent to watch them.

## 3. Watch (one subagent per video, R0.8, R0.9)
Spawn one Agent per video, all in one message (they are independent): `subagent_type: cx:cx-video-watcher`, model `sonnet`, effort `medium`, description `watch <id>`, foreground. Prompt:
```
URL: <url>
Dir: <learn dir>/videos/<id>/
Topic: <topic>
cx-video: node "<value of ${CLAUDE_PLUGIN_ROOT}>/bin/cx-video.mjs"
Watch this video per your instructions and end with your report block.
```
Keep each report (`VIDEO`, `STATUS`, `NOTES`, `FRAMES`, `GEMINI`, `TRANSCRIPT`, `CLEANUP`, `ISSUES`). A `failed` watcher: record it for the summary, do not retry in this run, leave it out of `index.json`. Never open the frames or grids it names.

## 4. Merge into topic.md (R0.10)
Read every `notes.md` of this run, plus the existing `<learn dir>/topic.md` when there is one. Write `<learn dir>/topic.md`:
```
# <Topic>
Updated: <YYYY-MM-DD> | Videos: <count in index> | Sources: see bottom

## <Concept>
- <claim> [<id> @ mm:ss](<url>&t=<N>s)
- <claim seen in two videos> [<id1> @ mm:ss](...) [<id2> @ mm:ss](...)
<code/config block copied verbatim from a notes.md, with its citation line>

## Sources
- [<title>](<url>) <channel>, <duration>, watched <YYYY-MM-DD>: `videos/<id>/notes.md`
```
- Ordered by concept (what a learner needs first), not by video.
- Deduplicated: one claim once, with every video that supports it cited.
- Every claim keeps the citation from its `notes.md`; a claim without one stays out.
- Code and config only as the notes give them (they come from frames); never retype or "fix" them.
- Re-run on the same topic: update `topic.md` in place. Keep earlier claims and citations, merge new ones into the existing concepts, add concepts where needed, extend `## Sources`.

Then update `<learn dir>/index.json`: append one entry per video watched in this run (a `--rewatch` video replaces its old entry), `{id, url, title, watched_at: <ISO date>, frames_kept: <n>, gemini: "used" | "<reason>"}`. Write both files with Write/Edit.

## 5. Knowledge base (R0.11)
From `topic.md` (mostly the notes' `Takeaways`), pick only reusable lessons and facts a future session would otherwise relearn (rules, gotchas, exact settings or exit codes), at most 5 per run. For each one:
1. `cx-kb search "<keywords>" --limit 5`. A hit that already says the same thing: skip it (count it as a duplicate).
2. Else `cx-kb add --title "<short>" --body "<1-3 lines, with the citation>" --type lesson|fact --tier global --source "<url>@<mm:ss>"`. Several at once: `cx-kb add --file <entries.json>` (JSON array of the same fields).

## 6. Run summary (R0.12)
Tell the user, in `CX_USER_LANG`, at most 12 lines:
- each video: id, title, status, frames kept, Gemini used or the fallback reason, notes path;
- `topic.md` path, concepts added or updated;
- cx-kb: entries added (refs) and duplicates skipped;
- raw media deleted (from the watchers' `CLEANUP`), and any `ISSUES`.
