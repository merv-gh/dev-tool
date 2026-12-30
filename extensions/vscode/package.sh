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
  --release|--offline) (cd "$root"; node "$here/package-runtime.cjs" "$stage" "$@") ;;
  '') node package-runtime.cjs "$stage" --offline ;;
  *) echo "Use --offline [PLATFORM BINARY] or --release ASSET_DIRECTORY vTAG" >&2; exit 2 ;;
esac
cp ../../LICENSE "$stage/"
cp ../../node_modules/jsonc-parser/LICENSE.md "$stage/JSONC-LICENSE.md"
mkdir -p out
out="$PWD/out/dev-tool-workspaces.vsix"
if [ "${1:-}" = --offline ] && [ -n "${2:-}" ]; then
  out="$PWD/out/dev-tool-workspaces-$2.vsix"
  set -- --target "$2"
else
  set --
fi
cd "$stage"
npx --yes @vscode/vsce@3.6.2 package --no-dependencies --allow-missing-repository --out "$out" "$@"
