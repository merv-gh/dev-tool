#!/bin/sh
# Release template. The build pins the tag and archive digest before publishing.
set -eu
umask 077
install_worker() {
  version='@TAG@'
  sha='@DIGEST@'
  case "$version" in v[0-9]*) ;; *) echo 'Use install_worker.sh from a release' >&2; exit 1;; esac
  case "$*" in '') webui=0;; --webui) webui=1;; *) echo 'Usage: sh install_worker.sh [--webui]' >&2; exit 2;; esac
  test "$(uname -s)-$(uname -m)" = Linux-x86_64 || { echo 'Requires Linux x86_64' >&2; exit 1; }
  for tool in sha256sum curl systemctl openssl tar flock; do command -v "$tool" >/dev/null || { echo "Missing worker prerequisite: $tool" >&2; exit 1; }; done
  systemctl --user show-environment >/dev/null
  root="$HOME/.local/share/dev-tool"
  unit="$HOME/.config/systemd/user"
  mkdir -p "$root" "$unit"
  chmod 700 "$root"
  cd "$root"
  exec 9>install.lock
  flock -n 9 || { echo 'Another install is active' >&2; exit 1; }
  tmp=$(mktemp -d "$root/.install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  release="worker-$sha"
  if [ ! -x "$release/dt-worker" ]; then
    if [ -n "${DT_WORKER_ARCHIVE:-}" ]; then
      cp "$DT_WORKER_ARCHIVE" "$tmp/package"
    else
      wget -qO "$tmp/package" "https://github.com/merv-gh/dev-tool/releases/download/$version/dt-worker-linux-x64.tar.gz"
    fi
    printf '%s  %s\n' "$sha" "$tmp/package" | sha256sum -c -
    mkdir "$tmp/release"
    tar -xzf "$tmp/package" -C "$tmp/release"
    chmod 700 "$tmp/release/dt-worker"
    mv "$tmp/release" "$release"
  fi
  if docker info >/dev/null 2>&1; then
    active=$(docker ps -q --filter label=dt.remote)
    test -z "$active" || { echo 'Retry when the worker is idle' >&2; exit 1; }
    docker compose -f "$release/compose.images.yml" pull node maven gradle testcontainers
    docker build -t dt-network:1 - < "$release/network.Dockerfile"
  elif [ "$webui" = 1 ]; then
    echo 'Open WebUI needs Docker Engine and Compose' >&2; exit 1
  else
    echo 'Docker unavailable. Network proxy only until Docker and build images are installed.' >&2
  fi
  if [ ! -s worker.key ]; then openssl rand -hex 32 > "$tmp/key"; mv "$tmp/key" worker.key; fi
  printf 'DT_WORKER_TOKEN=%s\n' "$(cat worker.key)" > "$tmp/env"
  mv "$tmp/env" .env.worker
  cat > "$tmp/unit" <<'UNIT'
[Unit]
Description=dev-tool personal worker
After=network.target
[Service]
WorkingDirectory=%h/.local/share/dev-tool
ExecStart=%h/.local/share/dev-tool/current/dt-worker --personal
Restart=on-failure
RestartSec=5
UMask=0077
[Install]
WantedBy=default.target
UNIT
  cp "$tmp/unit" "$unit/dt-personal.service"
  systemctl --user daemon-reload
  systemctl --user enable dt-personal.service
  old=$(readlink current || true)
  activate() {
    ln -s "$1" "$tmp/link" &&
    mv -Tf "$tmp/link" current &&
    systemctl --user restart dt-personal.service
  }
  healthy() {
    attempts=0
    while [ "$attempts" -lt 45 ]; do
      if printf 'Authorization: Bearer %s\n' "$(cat worker.key)" |
        curl --noproxy '*' -fs --max-time 2 -H @- http://127.0.0.1:4101/v1/info |
        grep -q '"laptopNetwork":true'; then return 0; fi
      sleep 1
      attempts=$((attempts+1))
    done
    return 1
  }
  if ! activate "$release" || ! healthy; then
    echo 'Worker health check failed. Rolling back.' >&2
    if [ -n "$old" ]; then activate "$old"; else systemctl --user disable --now dt-personal.service; rm -f current; fi
    exit 1
  fi
  if [ "$webui" = 1 ]; then
    if [ ! -s .env.webui ]; then
      printf 'WEBUI_SECRET_KEY=%s\nDT_UI_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > "$tmp/webui"
      mv "$tmp/webui" .env.webui
    fi
    export DT_WORKER_HOME="$root/.dt-worker" DT_WORKER_USER="$(id -u):$(id -g)"
    docker compose -p dt-personal --env-file .env.webui -f current/compose.pc.yml up -d
    echo 'Open WebUI on worker loopback port 3000'
  fi
  echo "Worker $version ready."
  if [ -z "${DT_WORKER_ARCHIVE:-}" ]; then echo "Add this SSH host to execution.workers on your laptop."; fi
}
install_worker "$@"
