#!/bin/sh
# Package only the compiled live extension and license, never its build directory.
set -eu
cd "$(dirname "$0")"
stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT
node build.cjs "$stage"
cp ../../LICENSE "$stage/"
mkdir -p out
out="$PWD/out/dev-tool-workspaces.vsix"
cd "$stage"
npx --yes @vscode/vsce@3.6.2 package --no-dependencies --allow-missing-repository --out "$out"
