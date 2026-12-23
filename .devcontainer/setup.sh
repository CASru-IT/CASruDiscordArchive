#!/usr/bin/env bash
set -euo pipefail

# Only change ownership of Docker volume roots, never the checkout or its contents.
for dir in node_modules apps/*/node_modules packages/*/node_modules packages/zipper/target .turbo .local/sessions; do
  if mountpoint -q "$dir"; then
    sudo chown "$(id -u):$(id -g)" "$dir"
  fi
done
git config --global --add safe.directory "$PWD"
pnpm install --frozen-lockfile
docker info >/dev/null
docker compose version
