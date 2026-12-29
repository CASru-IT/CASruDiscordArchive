#!/bin/bash
set -eu
umask 077
url=https://raw.githubusercontent.com/CASru-IT/CASruDiscordArchive/main/install/v0.1.0/compose.json
hash=597f1f4ac500f02023c62a7171d6134682c7a0a1829a154bdde8f382bfedf3e0
docker info >/dev/null
mkdir -p "$HOME/casru-v0.1.0"
cd "$HOME/casru-v0.1.0"
verify() {
  if command -v shasum >/dev/null; then
    printf '%s  %s\n' "$hash" "$1" | shasum -a 256 -c -
  else
    printf '%s  %s\n' "$hash" "$1" | sha256sum -c -
  fi
}
if [ -e compose.json ]; then
  verify compose.json
else
  file=$(mktemp ./setup.XXXXXXXX)
  trap 'rm -f "$file"' EXIT
  curl -fsSL "$url" -o "$file"
  verify "$file"
  docker compose -p casru-archive -f "$file" run --rm setup
  mv -n "$file" compose.json
  verify compose.json
fi
docker compose -p casru-archive -f compose.json up -d --wait --wait-timeout 300 web search
echo 'http://127.0.0.1:4100'
if [ "$(uname)" = Darwin ]; then open http://127.0.0.1:4100 || true; fi
