#!/usr/bin/env bash
# Keep the image's own initialization, secret handling and uvicorn flags.
set -eu
case "${DT_WEBUI_RECOVERY:-true}" in 0|false|off|no) exec bash start.sh "$@" ;; esac
if ! grep -q 'open_webui.main:app' start.sh; then
  echo 'dt: unknown Open WebUI launcher. Starting without recovery.' >&2
  exec bash start.sh "$@"
fi
export PYTHONPATH="/dt-webui${PYTHONPATH:+:$PYTHONPATH}"
# Keep the original working directory and exec chain for signal delivery.
script=$(sed -e 's|^SCRIPT_DIR=.*|SCRIPT_DIR=$PWD|' -e 's/open_webui.main:app/dt_webui:app/g' start.sh)
exec bash -c "$script" start.sh "$@"
