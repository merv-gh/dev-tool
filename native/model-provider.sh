#!/bin/sh
# Run in the PC installation directory. Only a WebUI-to-laptop credential
# belongs here. The real provider base and key stay on the laptop.
set -eu
umask 077
file=.env.webui
test -f "$file" && test ! -L "$file" || { echo "Pair the worker first" >&2; exit 1; }
base=http://dt-gateway:8443/model/v1
if grep -qxF "LLM_BASE_URL=$base" "$file" && grep -qxE 'DT_MODEL_TOKEN=[a-f0-9]{64}' "$file" &&
   grep -qxF 'LLM_API_KEY=${DT_MODEL_TOKEN}' "$file" && grep -qxF ENABLE_OPENAI_API=true "$file"; then
  exit 0
fi
if grep -Eq '^[[:space:]]*(export[[:space:]]+)?(LLM_BASE_URL|LLM_API_KEY|DT_MODEL_TOKEN|OPENAI_API_[A-Z_]+)=.+' "$file"; then
  echo 'A model provider is already configured. Preserve it and merge the new connection manually.' >&2
  exit 1
fi
tmp=$(mktemp "$file.XXXXXX")
trap 'rm -f "$tmp"' EXIT
sed -E '/^(LLM_BASE_URL|LLM_API_KEY|ENABLE_OPENAI_API|DT_MODEL_TOKEN)=/d' "$file" > "$tmp"
key=$(openssl rand -hex 32)
printf '\nENABLE_OPENAI_API=true\nLLM_BASE_URL=%s\nDT_MODEL_TOKEN=%s\n%s\n' "$base" "$key" 'LLM_API_KEY=${DT_MODEL_TOKEN}' >> "$tmp"
export DT_WORKER_HOME="$PWD/.dt-worker" DT_WORKER_USER="$(id -u):$(id -g)"
docker compose --env-file "$tmp" -f native/compose.pc.yml config --quiet
mv "$tmp" "$file"
