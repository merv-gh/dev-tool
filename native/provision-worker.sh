#!/bin/sh
# Fresh Linux installation only. No configuration is sourced or printed.
set -eu
umask 077
for file in .env.worker .env.webui; do
  if [ -L "$file" ] || { [ -e "$file" ] && [ ! -f "$file" ]; }; then
    echo "Expected regular private pairing files" >&2
    exit 1
  fi
done
# A worker without WebUI is an explicitly supported existing setup.
if [ -f .env.worker ]; then exit 0; fi
if [ -e .env.webui ] || [ -e .dt-worker ] || [ -e pc-setup ]; then
  echo 'Previous pairing detected. Restore .env.worker before installing.' >&2
  exit 1
fi
temp=$(mktemp -d ./.pair.XXXXXX)
trap 'rm -r "$temp"' EXIT
for role in worker webui; do
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      DT_WORKER_TOKEN=|DT_UI_TOKEN=|WEBUI_SECRET_KEY=)
        value=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
        test "${#value}" = 64
        line=$line$value ;;
    esac
    printf '%s\n' "$line"
  done < "native/$role.env.example" > "$temp/$role"
done
grep -Eq '^DT_WORKER_TOKEN=[0-9a-f]{64}$' "$temp/worker"
grep -Eq '^DT_UI_TOKEN=[0-9a-f]{64}$' "$temp/webui"
grep -Eq '^WEBUI_SECRET_KEY=[0-9a-f]{64}$' "$temp/webui"
# Publish without clobbering a concurrent installer.
ln "$temp/webui" .env.webui
ln "$temp/worker" .env.worker
echo 'Created private worker and WebUI credentials. The laptop pairs over SSH.' >&2
