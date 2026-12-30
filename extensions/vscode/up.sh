#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
npm run build
dir=extensions/vscode
node "$dir/build.cjs" "$dir/out/extension"
if [ ! -f "$dir/out/ide.tgz" ]; then
  curl -fsSL --retry 3 https://github.com/coder/code-server/releases/download/v4.151.0/code-server-4.151.0-linux-amd64.tar.gz -o "$dir/out/ide.tmp"
  mv "$dir/out/ide.tmp" "$dir/out/ide.tgz"
fi
docker compose -f docker-compose.yml -f "$dir/compose.yml" up -d --wait --build ide
