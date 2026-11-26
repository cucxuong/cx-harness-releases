set -euo pipefail
[ $# -ge 2 ] || { echo "usage: setup.sh <repo> <name> [rev]" >&2; exit 2; }
repo=$1; name=$2; rev=${3:-}
NODE_VERSION=${NODE_VERSION:-22.23.5}
NODE=node-v$NODE_VERSION-linux-x64
mkdir -p "$HOME/.local" "$HOME/evalrun"
cd "$HOME/.local"
if [ ! -x "$HOME/.local/$NODE/bin/node" ]; then
  curl -fsSLO "https://nodejs.org/dist/v$NODE_VERSION/$NODE.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" | grep " $NODE.tar.xz\$" | sha256sum -c -
  tar -xf "$NODE.tar.xz"
  rm "$NODE.tar.xz"
fi
export PATH="$HOME/.local/$NODE/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
grep -q 'cx eval path' "$HOME/.profile" 2>/dev/null || printf '\n# cx eval path\nexport PATH="%s/.local/%s/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"\n' "$HOME" "$NODE" >> "$HOME/.profile"
node -v
npm -v
command -v claude >/dev/null 2>&1 || npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_VERSION:-latest}"
claude --version
dest=$HOME/evalrun/$name
rm -rf "$dest"
mkdir -p "$dest"
if [ -n "$rev" ]; then
  git -c safe.directory='*' -c core.autocrlf=false -C "$repo" archive "$rev" plugin | tar -x -C "$dest"
else
  cp -r "$repo/plugin" "$dest/plugin"
fi
printf '%s: exec skill %s chars, CR bytes in build.sh: %s\n' "$name" "$(wc -m < "$dest/plugin/skills/exec/SKILL.md")" "$(grep -c $'\r' "$dest/plugin/evals/_fixture/build.sh" || true)"
for tool in socat rg bwrap; do command -v "$tool" >/dev/null 2>&1 || echo "missing: $tool (the owner installs it with apt-get, see BASELINE.md)" >&2; done
claude auth status 2>&1 | grep -q '"loggedIn": true' || echo "not logged in: the owner runs \`claude\` once inside WSL" >&2
