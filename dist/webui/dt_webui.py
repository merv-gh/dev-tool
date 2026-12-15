"""ASGI entry for the bundled Open WebUI. Keep routing, grants and tools native."""
from fastapi import HTTPException
from open_webui.main import app
from open_webui.utils import chat
from dt_recovery import CompactionError, recover

_connector = chat.generate_openai_chat_completion


async def _completion(request, form_data, user):
    try:
        return await recover(_connector, request, form_data, user)
    except CompactionError as exc:
        # A returned error response would trigger WebUI's transcript fallback.
        raise HTTPException(status_code=502, detail=str(exc)) from exc


# This is the last connector call for both the initial turn and native tool
# follow-ups. Do not retry main.chat_completion_handler or middleware.
chat.generate_openai_chat_completion = _completion

# Open WebUI 0.12.4 searches only deferred schemas. Include the dt tools
# already loaded for this request too, without changing provider visibility,
# access checks, approvals or dispatch. Never fetch tools from another chat.
from open_webui.utils import middleware, tool_search

_apply_search = middleware.apply_tool_search
_build_manifest = tool_search.build_deferred_tools_manifest


def _is_dt(tool):
    return tool.get("type") == "external" and tool.get("tool_id") in ("server:dt", "server:openapi:dt")


async def _search(form_data, metadata, tools_dict, extra_tools=None):
    deferred = await _apply_search(form_data, metadata, tools_dict, extra_tools)
    if deferred:
        active = [name for name, tool in tools_dict.items() if name not in deferred and _is_dt(tool)]
        if active:
            metadata["deferred_tools"] = [*metadata["deferred_tools"], *active]
    return deferred


def _manifest(tools_dict, deferred):
    # Hundreds of full descriptions would consume the small model's window.
    # WebUI still ranks the full specs and returns them on demand.
    dt = [name for name in deferred if _is_dt(tools_dict[name])]
    if len(dt) < 20:
        return _build_manifest(tools_dict, deferred)
    other = [name for name in deferred if not _is_dt(tools_dict[name])]
    manifest = _build_manifest(tools_dict, other)
    names = ", ".join(dt)
    if len(names) > 8000:
        names = names[:8000].rsplit(", ", 1)[0] + ", …"
    return manifest.replace("</available_tools>", "Search dt tools by keyword or name: " + names + "\n</available_tools>")


middleware.apply_tool_search = _search
tool_search.build_deferred_tools_manifest = _manifest

# Native discovery silently omits a failed spec from its list. Retry just
# that document before WebUI saves a partial server list.
from open_webui.utils import tools as _native_tools
from dt_discovery import guarded_discovery

if getattr(_native_tools, "ENABLE_TOOL_SERVERS", False):
    _native_tools.get_tool_servers_data = guarded_discovery(_native_tools.get_tool_servers_data)
