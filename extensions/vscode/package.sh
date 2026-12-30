#!/bin/sh
# Package only the compiled live extension and license, never its build directory.
set -eu
root=$PWD
cd "$(dirname "$0")"
here=$PWD
stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT
node build.cjs "$stage"
case "${1:-}" in
  --release) (cd "$root"; node "$here/package-runtime.cjs" "$stage" "$@") ;;
  --offline|'') node package-runtime.cjs "$stage" --offline ;;
  *) echo "Use --offline or --release ASSET_DIRECTORY vTAG" >&2; exit 2 ;;
esac
cp ../../LICENSE "$stage/"
mkdir -p out
out="$PWD/out/dev-tool-workspaces.vsix"
cd "$stage"
npx --yes @vscode/vsce@3.6.2 package --no-dependencies --allow-missing-repository --out "$out"
