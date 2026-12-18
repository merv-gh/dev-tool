#!/bin/sh
# Native demo dependencies are kept outside the production package.
set -eu
cd "$(dirname "$0")/../.."
cache="$PWD/work/browser-sql"
mkdir -p "$cache"
if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
  JAVA_HOME=$(/usr/libexec/java_home -F -v 21 2>/dev/null || true)
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
for bin in node git java javac curl unzip npm; do
  command -v "$bin" >/dev/null || { echo "Missing $bin" >&2; exit 1; }
done
[ -d node_modules/playwright ] || npm ci
if ! node -e "require('fs').accessSync(require('playwright').chromium.executablePath())" 2>/dev/null; then
  node node_modules/playwright/cli.js install chromium
fi
download(){
  curl -fLSs --retry 2 "$1" -o "$2.tmp"
  node -e 'const fs=require("node:fs"),h=require("node:crypto").createHash("sha256");fs.createReadStream(process.argv[1]).on("data",c=>h.update(c)).on("end",()=>{if(h.digest("hex")!==process.argv[2])throw Error("Checksum mismatch")})' "$2.tmp" "$3"
  mv "$2.tmp" "$2"
}
if [ -z "${PG_BIN:-}" ] && command -v initdb >/dev/null; then PG_BIN=$(dirname "$(command -v initdb)"); fi
if [ -z "${PG_BIN:-}" ] || [ -z "${MCP_CLI:-}" ]; then
  platform=$(node -p 'process.platform+"-"+process.arch')
  install_tools(){
    set -- @playwright/mcp@0.0.83
    if [ -z "${PG_BIN:-}" ]; then set -- "$@" "@embedded-postgres/$platform@16.16.0-beta.19"; fi
    npm install --prefix "$cache" --ignore-scripts --no-audit --no-fund "$@"
  }
  if [ ! -f "$cache/node_modules/@playwright/mcp/cli.js" ] || [ ! -x "${PG_BIN:-$cache/node_modules/@embedded-postgres/$platform/native/bin}/initdb" ]; then
    install_tools
    if [ -z "${PG_BIN:-}" ]; then node "$cache/node_modules/@embedded-postgres/$platform/scripts/hydrate-symlinks.js"; fi
  fi
  PG_BIN=${PG_BIN:-"$cache/node_modules/@embedded-postgres/$platform/native/bin"}
  MCP_CLI=${MCP_CLI:-"$cache/node_modules/@playwright/mcp/cli.js"}
fi
if [ -z "${JDBC_JAR:-}" ]; then
  JDBC_JAR="$cache/postgresql-42.7.11.jar"
  if [ ! -f "$JDBC_JAR" ]; then
    download https://repo.maven.apache.org/maven2/org/postgresql/postgresql/42.7.11/postgresql-42.7.11.jar "$JDBC_JAR" 1981b31d3993c58702783c1cddf10a34e48c1f413d70ff1cb6def0a143484647
  fi
fi
if [ -z "${JOERN_CLI:-}" ]; then
  JOERN_CLI="$cache/joern-cli"
  if [ ! -f "$cache/.joern-4.0.564" ]; then
    echo 'Downloading Joern 4.0.564 (2.1 GB, first launch only)…'
    download https://github.com/joernio/joern/releases/download/v4.0.564/joern-cli.zip "$cache/joern.zip" 983309feb73b39371bc349d012397127495291e381bdf8be9206678b7cf51cf9
    unzip -oq "$cache/joern.zip" 'joern-cli/lib/*' 'joern-cli/frontends/javasrc2cpg/*' 'joern-cli/javasrc2cpg' 'joern-cli/joern' -d "$cache"
    rm "$cache/joern.zip"
    touch "$cache/.joern-4.0.564"
  fi
fi
export JOERN_CLI PG_BIN MCP_CLI JDBC_JAR
exec node demo/browser-sql/run.js "$@"
