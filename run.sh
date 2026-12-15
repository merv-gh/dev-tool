#!/bin/sh
# docker compose for dt, with config and data in one folder.
#   ./run.sh [--home DIR] [--no-webui|--tools-only] [--no-semantic] <compose args>
#   ./run.sh --home ~/dt up -d        full stack (profiles from COMPOSE_PROFILES in DIR/.env)
#   ./run.sh --home ~/dt --no-webui up -d    dt and supporting services, for an existing Open WebUI
#   ./run.sh --home ~/dt --tools-only up -d   only the dt tool server (for an Open WebUI / MCP client you already run)
#   ./run.sh --home ~/dt logs -f dt           ./run.sh --home ~/dt down
# DIR defaults to $DT_HOME, else this folder. It holds config.json + .env (or the older .env.<env> files).
set -e
# Local bootstrap protocol: exec transfers ownership to Compose; it is not a
# claim that the containers are healthy. No host Node installation is needed.
RUN_PHASE=options
run_phase() {
  case "$RUN_PHASE:$1" in options:home|home:configured|configured:prepared|prepared:delegating) RUN_PHASE=$1 ;;
    *) echo "invalid run transition $RUN_PHASE -> $1" >&2; exit 1 ;;
  esac
}
cd "$(dirname "$0")"
CODE=$(pwd)
HOME_DIR=${DT_HOME:-$CODE}
TOOLS_ONLY=
NO_WEBUI=
NO_SEMANTIC=
OBSERVABILITY=
while [ $# -gt 0 ]; do
  case "$1" in
    --home) HOME_DIR=$2; shift 2 ;;
    --home=*) HOME_DIR=${1#--home=}; shift ;;
    --tools-only) TOOLS_ONLY=1; shift ;;
    --no-webui) NO_WEBUI=1; shift ;;
    --observability) OBSERVABILITY=1; shift ;;
    --no-semantic) NO_SEMANTIC=1; shift ;;
    *) break ;;
  esac
done
run_phase home
mkdir -p "$HOME_DIR"
HOME_DIR=$(cd "$HOME_DIR" && pwd)

if [ -f "$HOME_DIR/.env" ]; then ENV_FILE=$HOME_DIR/.env
elif [ -f "$HOME_DIR/.env.personal" ]; then ENV_FILE=$HOME_DIR/.env.personal   # older layout
else
  echo "no $HOME_DIR/.env yet. Start from the examples:" >&2
  echo "  cp $CODE/.env.example $HOME_DIR/.env && cp $CODE/config.example.json $HOME_DIR/config.json" >&2
  exit 1
fi
[ -f "$HOME_DIR/config.json" ] || [ -f "$HOME_DIR/envs.json" ] || ls "$HOME_DIR"/.env.* >/dev/null 2>&1 ||
  echo "note: no config.json in $HOME_DIR; dt starts, but has no environments to index" >&2
run_phase configured

# bind mounts: create them as you, not as root
mkdir -p "$HOME_DIR/cache" "$HOME_DIR/repos" "$HOME_DIR/passports" "$HOME_DIR/plugins"
[ -f "$HOME_DIR/cache/browser.env" ] || : > "$HOME_DIR/cache/browser.env"

export DT_HOME_DIR="$HOME_DIR"
# Read only literal settings, never execute a secrets file as a shell script.
env_value() {
  awk -v key="$1" '
    { line=$0; sub(/^[[:space:]]*(export[[:space:]]+)?/, "", line)
      if (line !~ "^" key "[[:space:]]*=") next
      sub(/^[^=]*=[[:space:]]*/, "", line); sub(/[[:space:]]+#[^\r]*$/, "", line); sub(/[[:space:]\r]+$/, "", line)
      quote=substr(line,1,1); if ((quote == "\047" || quote == "\042") && substr(line,length(line),1) == quote) line=substr(line,2,length(line)-2)
      value=line; found=1 }
    END { if (found) print value; else exit 1 }' "$ENV_FILE"
}
# run the containers as you, so files in the config folder (repos/, cache/) are yours and git can manage them
[ -n "${DT_UID:-}" ] || grep -q '^DT_UID=' "$ENV_FILE" || export DT_UID=$(id -u)
[ -n "${DT_GID:-}" ] || grep -q '^DT_GID=' "$ENV_FILE" || export DT_GID=$(id -g)
# dt and the build runner share a token (the runner has Docker access: nothing else may send it commands)
if ! grep -q '^DT_RUNNER_TOKEN=' "$ENV_FILE"; then
  printf '\n# dt <-> build runner (written by run.sh)\nDT_RUNNER_TOKEN=%s\n' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')" >> "$ENV_FILE"
fi
# the group of the Docker socket as the runner sees it: Docker Desktop 0, a Linux engine its docker group
if [ -z "${DT_DOCKER_GID:-}" ] && ! grep -q '^DT_DOCKER_GID=' "$ENV_FILE"; then
  if docker info --format '{{.OperatingSystem}}' 2>/dev/null | grep -qi 'docker desktop'; then export DT_DOCKER_GID=0
  elif [ -S /var/run/docker.sock ]; then export DT_DOCKER_GID=$(stat -c %g /var/run/docker.sock 2>/dev/null || stat -f %g /var/run/docker.sock)
  fi
fi
if [ -n "$TOOLS_ONLY" ]; then export COMPOSE_PROFILES=
else
  if [ -z "${COMPOSE_PROFILES+set}" ]; then
    COMPOSE_PROFILES=$(env_value COMPOSE_PROFILES) || COMPOSE_PROFILES=webui,browser,graph,jdk,testdb
  fi
  # Expand Compose's wildcard so --no-webui can exclude the chat profile too.
  if [ -n "$NO_WEBUI" ]; then
    COMPOSE_PROFILES=$(printf '%s' "$COMPOSE_PROFILES" | awk -F, '
      function add(p) { if (p != "" && p != "webui" && !seen[p]++) { printf "%s%s", sep, p; sep="," } }
      { for (i=1;i<=NF;i++) { p=$i; gsub(/^[[:space:]]+|[[:space:]]+$/, "", p)
          if (p == "*") { add("browser"); add("graph"); add("jdk"); add("testdb"); add("semantic") } else add(p) } }')
  fi
  # Include the new worker for existing .env profile lists too. An explicitly empty
  # list still means tools only; --no-semantic / DT_SEMANTIC_ENABLED=0 opts out.
  SEMANTIC_ENABLED=${DT_SEMANTIC_ENABLED-$(env_value DT_SEMANTIC_ENABLED || true)}
  if [ -n "$COMPOSE_PROFILES" ] && [ -z "$NO_SEMANTIC" ] && [ "$SEMANTIC_ENABLED" != 0 ] && [ "$SEMANTIC_ENABLED" != false ]; then
    case ",$COMPOSE_PROFILES," in *,semantic,*) ;; *) COMPOSE_PROFILES=$COMPOSE_PROFILES,semantic ;; esac
    if [ -z "${DT_SEMANTIC_URL-$(env_value DT_SEMANTIC_URL || true)}" ]; then export DT_SEMANTIC_URL=http://semantic:4110; fi
    if [ -z "${DT_SEMANTIC_TOKEN-$(env_value DT_SEMANTIC_TOKEN || true)}" ]; then
      DT_SEMANTIC_TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
      export DT_SEMANTIC_TOKEN
      printf '\n# dt <-> semantic worker (written by run.sh)\nDT_SEMANTIC_TOKEN=%s\n' "$DT_SEMANTIC_TOKEN" >> "$ENV_FILE"
    fi
  else
    # Remove an existing semantic profile when the explicit opt-out is used.
    COMPOSE_PROFILES=$(printf '%s' "$COMPOSE_PROFILES" | awk -F, '{for(i=1;i<=NF;i++)if($i!="semantic"&&$i!=""){printf "%s%s",sep,$i;sep=","}}')
  fi
  export COMPOSE_PROFILES
fi
if [ -n "$OBSERVABILITY" ]; then
  COMPOSE_PROFILES=${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}observability
  export COMPOSE_PROFILES
  export DT_OPERATIONAL_METRICS=${DT_OPERATIONAL_METRICS:-1}
  export OTEL_EXPORTER_OTLP_ENDPOINT=${OTEL_EXPORTER_OTLP_ENDPOINT:-http://otel-collector:4318}
fi
run_phase prepared
# Compose cannot see bind-mounted changes. Include every runtime asset: views and
# worker scripts can be cached by a long-lived process too.
export DT_BUNDLE_REVISION=$(cd "$CODE/dist" && find . -type f -exec cksum {} + | LC_ALL=C sort | cksum | awk '{print $1 "-" $2}')
# WebUI imports these scripts once at startup. Leave active chats alone on unrelated builds.
export DT_WEBUI_REVISION=$(cd "$CODE/dist" && find . -type f -path './webui/*.py' -exec cksum {} + | LC_ALL=C sort | cksum | awk '{print $1 "-" $2}')
# Refresh the worker's vendored runtime after git pull. Docker caches unchanged layers.
if [ "${1:-}" = up ]; then
  shift
  case " $* " in *' --no-build '*|*' --build '*) set -- up "$@" ;; *) set -- up --build "$@" ;; esac
fi
run_phase delegating
exec docker compose --project-directory "$CODE" -f "$CODE/docker-compose.yml" --env-file "$ENV_FILE" "$@"
