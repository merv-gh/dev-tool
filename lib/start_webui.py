"""Start the stock image with the recovery connector, even on CRLF mounts."""
import os
from pathlib import Path
import re
import sys

args = sys.argv[1:]
if os.getenv("DT_WEBUI_RECOVERY", "true").lower() in {"0", "false", "off", "no"}:
    os.execvp("bash", ["bash", "start.sh", *args])

script = Path("start.sh").read_text(encoding="utf-8")
if "open_webui.main:app" not in script:
    print("dt: unknown Open WebUI launcher. Starting without recovery.", file=sys.stderr)
    os.execvp("bash", ["bash", "start.sh", *args])

# Preserve the image's initialization, secret handling, flags and signal delivery.
directory = str(Path(__file__).resolve().parent)
previous = os.environ.get("PYTHONPATH")
os.environ["PYTHONPATH"] = directory + (os.pathsep + previous if previous else "")
script = re.sub(r"^SCRIPT_DIR=.*$", "SCRIPT_DIR=$PWD", script, flags=re.MULTILINE)
script = script.replace("open_webui.main:app", "dt_webui:app")
os.execvp("bash", ["bash", "-c", script, "start.sh", *args])
