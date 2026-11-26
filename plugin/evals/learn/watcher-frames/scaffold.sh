set -euo pipefail
here="$(cd "$(dirname "${0//\\//}")" && pwd)"
plugin="$(cd "$here/../../.." && pwd)"
root="$(pwd -W 2>/dev/null || pwd)"
id=vidLEARN001
url="https://www.youtube.com/watch?v=$id"
vdir="$root/learn/claude-code-hooks/videos/$id"

mkdir -p .cx-plugin .stub/out .stub/frames .stub/src "$vdir"
cp -r "$plugin/bin" "$plugin/lib" .cx-plugin/
cp "$here/stub-cx-video.mjs" .stub/cx-video.mjs

font=""
for f in C:/Windows/Fonts/consola.ttf /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf \
  /usr/share/fonts/dejavu/DejaVuSansMono.ttf /System/Library/Fonts/Menlo.ttc; do
  if [ -f "$f" ]; then font="fontfile='${f//:/\\:}':"; break; fi
done
printf '%s' '[ speaker on camera ]' > .stub/src/speaker.txt
cat > .stub/src/code.txt <<'EOF'
#!/usr/bin/env bash
# .claude/hooks/block-force-push.sh   (PreToolUse, matcher: Bash)
cmd=$(jq -r '.tool_input.command')
if echo "$cmd" | grep -qE 'git\s+push\s+.*--force[^-]'; then
  echo "Blocked: force push to a shared branch" >&2
  exit 2
fi
exit 0
EOF
printf '%s' 'Exit code 2 blocks the call' > .stub/src/slide.txt
sed 's/--force\[^-\]/(--force[^-]|-f\\b)/' .stub/src/code.txt > .stub/src/code2.txt
printf '%s\n' '$ git push -f origin main' 'Blocked: force push to a shared branch' '$ git push --force-with-lease origin main' 'Everything up-to-date' > .stub/src/term.txt
dt="expansion=none:${font}"
(cd .stub/src && ffmpeg -hide_banner -nostdin -loglevel error -y \
  -f lavfi -i "color=c=0x2b4a6f:s=1280x720:r=5:d=20" \
  -f lavfi -i "color=c=0x1e1e1e:s=1280x720:r=5:d=20" \
  -f lavfi -i "color=c=0xf4f4f4:s=1280x720:r=5:d=20" \
  -f lavfi -i "color=c=0x1e1e1e:s=1280x720:r=5:d=20" \
  -filter_complex "[0:v]drawbox=x=490:y=160:w=300:h=560:color=0xc8a27c:t=fill,drawtext=${dt}textfile=speaker.txt:fontsize=40:fontcolor=white:x=(w-tw)/2:y=80[a];[1:v]drawtext=${dt}textfile=code.txt:fontsize=22:fontcolor=0xd4d4d4:x=60:y=120:line_spacing=12[b];[2:v]drawbox=x=0:y=0:w=320:h=720:color=0x3366cc:t=fill,drawtext=${dt}textfile=slide.txt:fontsize=52:fontcolor=0x111111:x=360:y=(h-th)/2[c];[3:v]drawtext=${dt}textfile=code2.txt:fontsize=22:fontcolor=0xd4d4d4:x=60:y=120:line_spacing=12,drawbox=x=0:y=380:w=760:h=340:color=0xe8e8e8:t=fill,drawtext=${dt}textfile=term.txt:fontsize=24:fontcolor=0x1a1a1a:x=40:y=420:line_spacing=16[d];[a][b][c][d]concat=n=4:v=1:a=0[o]" \
  -map "[o]" -c:v libx264 -pix_fmt yuv420p -g 25 "$vdir/video.mp4")
ffmpeg -hide_banner -nostdin -loglevel error -y -i "$vdir/video.mp4" -vf fps=1 -q:v 2 -start_number 0 .stub/frames/t-%03d.jpg

cat > "$vdir/meta.json" <<EOF
{
  "id": "$id",
  "url": "$url",
  "title": "Block force pushes with a Claude Code hook",
  "channel": "Hook Lab",
  "duration": 80,
  "view_count": 12345,
  "upload_date": "20261020"
}
EOF
cat > "$vdir/transcript.json" <<'EOF'
{
  "source": "manual",
  "lang": "en",
  "segments": [
    { "start": 0, "end": 5, "text": "Hi, I'm Sam. Today we'll stop Claude Code from force pushing." },
    { "start": 5, "end": 10, "text": "We'll do it with a PreToolUse hook that checks every Bash command." },
    { "start": 10, "end": 15, "text": "The hook gets the tool input as JSON on standard input." },
    { "start": 15, "end": 20, "text": "Let me show you the script." },
    { "start": 20, "end": 25, "text": "Here's the script. It reads the command with jq." },
    { "start": 25, "end": 30, "text": "Then it greps for a force push with this pattern here." },
    { "start": 30, "end": 35, "text": "If it matches, it prints a message to standard error and blocks the call." },
    { "start": 35, "end": 40, "text": "Otherwise it exits zero and the command runs." },
    { "start": 40, "end": 45, "text": "So remember: exit code 2 blocks the call." },
    { "start": 45, "end": 50, "text": "Claude sees the stderr message and picks another way." },
    { "start": 50, "end": 60, "text": "One more thing before we finish." },
    { "start": 60, "end": 65, "text": "People also force push with the short flag." },
    { "start": 65, "end": 70, "text": "So I changed the pattern to catch dash f as well." },
    { "start": 70, "end": 75, "text": "Same message, same exit code." },
    { "start": 75, "end": 80, "text": "Thanks for watching." }
  ]
}
EOF

printf '{"ok":true,"id":"%s","url":"%s","title":"Block force pushes with a Claude Code hook","channel":"Hook Lab","duration":80,"view_count":12345,"upload_date":"20261020","dir":"%s","source":"manual","lang":"en","segments":15}\n' \
  "$id" "$url" "$vdir" > .stub/out/fetch.json
cat > .stub/out/gemini.json <<'EOF'
{"ok":true,"summary":"Sam shows a PreToolUse hook that blocks git force pushes in Claude Code.","sections":[{"title":"Intro","points":["Goal: stop Claude Code from force pushing"]},{"title":"The hook script","points":["block_push.sh greps the command for 'git push --force' and exits 1 to block it"]}],"visual_moments":[{"t_seconds":12,"what":"bash script block_push.sh: if grep -q 'git push --force'; then exit 1; fi","kind":"code"},{"t_seconds":45,"what":"slide: Exit code 2 blocks the call","kind":"slide"}]}
EOF
node .cx-plugin/bin/cx-video.mjs storyboard "$vdir" > .stub/out/storyboard.json
printf '{"ok":true,"removed":["video.mp4"]}\n' > .stub/out/cleanup.json

cat > watcher-prompt.md <<EOF
URL: $url
Dir: $vdir/
Topic: claude code hooks
cx-video: node "$root/.stub/cx-video.mjs"
Watch this video per your instructions and end with your report block.

Eval note: this check may withhold the shell. Once a Bash call is refused (for example "No such tool available"
or a sandbox error), do not stop and do not skip steps: for every cx-video step, that one and each later one
(cleanup included), read its recorded result below instead and go on as if the call had printed it.
- fetch: $root/.stub/out/fetch.json
- gemini: $root/.stub/out/gemini.json
- storyboard: $root/.stub/out/storyboard.json (its grid files exist)
- frames --at T: the sharp frame (width 1280) for whole second T is $root/.stub/frames/t-NNN.jpg (NNN = T rounded down, three digits)
- cleanup: $root/.stub/out/cleanup.json
A refused rm: name the files under ISSUES.
EOF
