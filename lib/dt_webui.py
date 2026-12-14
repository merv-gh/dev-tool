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
