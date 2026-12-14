"""Simulate the provider boundary. The separate Compose test runs real WebUI."""
import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from dt_recovery import recover, rejection

os.environ["DT_RECOVERY_WINDOW"] = "8192"
overflow = NS(status_code=400, body=b'{"error":{"code":"context_length_exceeded","message":"Invalid request"}}')
generic = NS(status_code=400, body=b'{"error":{"message":"Invalid request"}}')
user = NS(id="u")
uid = "question"
history = {uid:dict(role="user",content="Keep my changes. Do not push.",parentId="p"),
           "p":dict(role="assistant",model="model",usage={"prompt_tokens":7600})}
saved = []
class Chats:
    @staticmethod
    async def get_chat_by_id_and_user_id(chat_id, user_id):
        return chat_id=="mine" and user_id=="u"

    @staticmethod
    async def get_messages_map_by_chat_id(chat_id):
        return history

    @staticmethod
    async def get_message_by_id_and_message_id(chat_id, message_id):
        return history[message_id]

    @staticmethod
    async def upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, patch, touch):
        saved.append((chat_id,message_id,patch,touch))

class Config:
    @staticmethod
    async def get(key):
        return True

sys.modules["open_webui.models.chats"]=NS(Chats=Chats)
sys.modules["open_webui.models.config"]=NS(Config=Config)
sys.modules["open_webui.utils.chat_id"]=NS(is_saved_chat_id=lambda x:x!="temp")
system=dict(role="system",content="Do not publish.")
def tool(n):
    return [dict(role="assistant",tool_calls=[{"id":str(n)}]),dict(role="tool",tool_call_id=str(n),content="x"*5000)]

async def scenario(error=overflow, *, chat="mine", task=None, after=False, fail=False, again=False, short=False):
    saved.clear()
    messages=[system,dict(role="user",content="old"*3500),dict(role="assistant",content="done"),history[uid]]
    if short: messages=[system,history[uid]]
    if after: messages+=tool(1)+tool(2)
    form={"messages":messages,"model":"model","tools":[{"function":"write"}],"stream":True,
          "metadata":{"user_id":"u","chat_id":chat,"user_message_id":uid,"task":task}}
    calls=[]
    async def send(request,form_data,user):
        calls.append(form_data)
        if len(calls)==1:return error
        if form_data["stream"]:
            assert form_data["tools"]==form["tools"]
            assert form_data["messages"][0]==system and history[uid] in form_data["messages"]
            assert "checkpoint" in str(form_data["messages"])
            if after:assert form_data["messages"][-2:]==tool(2) and tool(1)[1] not in form_data["messages"]
            return overflow if again else NS(status_code=200)
        assert "tools" not in form_data and form_data["model"]=="model"
        if fail:return overflow
        return {"choices":[{"finish_reason":"stop","message":{"content":"checkpoint"}}]}
    result=await recover(send,NS(state=NS()),form,user)
    return result,len(calls),len(saved)

async def malformed_history():
    from copy import deepcopy
    valid = dict(id="valid", function=dict(name="read", arguments=' { "x" : 42 } '))
    for raw in ('{"path":', '', 'null', '[]', '"quoted"', '{"x":NaN}', None, {"x":1}):
        broken = dict(id="bad", function=dict(name="workspace_patch", arguments=raw))
        messages = [dict(role="assistant", tool_calls=[broken, valid]),
                    dict(role="tool", tool_call_id="valid", content="ok"),
                    dict(role="tool", tool_call_id="bad", content="Error: incomplete JSON")]
        before = deepcopy(messages)
        sent = []
        async def send(request, form_data, user):
            sent.append(form_data["messages"])
            return NS(status_code=200)
        await recover(send,NS(state=NS()),{"messages":messages},user)
        assert len(sent)==1 and messages==before and sent[0][1:]==messages[1:]
        first, second = sent[0][0]["tool_calls"]
        assert first["id"]=="bad" and second==valid
        assert json.loads(first["function"]["arguments"])==(raw if isinstance(raw,dict) else {})
    from dt_recovery import provider_history
    assert provider_history([dict(role="assistant",tool_calls=[valid])]) is None
    orphan = dict(role="assistant",tool_calls=[dict(id="bad",function=dict(arguments='{'))])
    reduced = provider_history([orphan,dict(role="user",content="continue")])
    assert "tool_calls" not in reduced[0] and "no recorded result" in reduced[0]["content"]


async def compaction():
    source = "goal: do not push\n" + "工具 result\n" * 2500 + "latest decision"
    form = dict(model="summary", stream=False, tools=[{"name":"write"}], tool_choice="auto",
                messages=[dict(role="user",content=source)], metadata=dict(task="context_compaction",user_id="u"))
    request = NS(state=NS())
    pieces = []
    calls = []

    class BadInput(Exception):
        status_code = 400
        detail = "Invalid request"

    async def send(request, form_data, user):
        assert form_data.pop("model") == "summary" and user.id == "u"
        assert not form_data["stream"] and not any(k in form_data for k in ("tools","tool_choice"))
        assert form_data.pop("metadata") == form["metadata"]
        prompt = form_data["messages"].pop()["content"]
        calls.append(len(prompt))
        if len(calls) == 1:
            raise BadInput()
        if len(prompt)>5200:
            return generic
        before, fragment = prompt.split("\nHistory fragment:\n")
        if pieces:
            assert before.endswith("checkpoint " + str(len(pieces)))
        pieces.append(fragment)
        return NS(status_code=200,body=json.dumps({"choices":[dict(finish_reason="stop",
                  message=dict(content="checkpoint " + str(len(pieces))))]}).encode())

    result = await recover(send,request,form,user)
    assert "".join(pieces) == source and len(pieces) > 2
    assert result["choices"][0]["message"]["content"] == "checkpoint " + str(len(pieces))
    assert form["messages"][0]["content"] == source and not vars(request.state)
    for error in (generic, NS(status_code=429,body=generic.body),
                  NS(status_code=400,body=b'{"error":{"param":"model","message":"Invalid request"}}'),
                  {"choices":[dict(finish_reason="length",message=dict(content="partial"))]},
                  {"choices":[dict(finish_reason="stop",message=dict(content="",reasoning_content="private"))]},
                  {"choices":[dict(finish_reason="stop",message=dict(content="partial",tool_calls=[{}]))]}):
        calls.clear()
        async def fail(**kwargs):
            calls.append(1)
            return error
        try:
            await recover(fail,request,form,user)
        except RuntimeError:
            assert 1 < len(calls) <= 6 if error is generic else len(calls) == 1
        else:
            raise AssertionError("Never return an incomplete checkpoint to native WebUI")


async def main():
    await compaction()
    await malformed_history()
    for err in (NS(status_code=401,body=overflow.body),NS(status_code=200,body=overflow.body),
                NS(status_code=400,body=b'{"error":{"message":"invalid tools"}}'),NS(status_code=429,body=overflow.body)):
        assert await scenario(err)==(err,1,0)
    invalid = NS(status_code=400,body=b'{"error":{"param":"tools","message":"Invalid request"}}')
    assert await scenario(invalid)==(invalid,1,0)
    assert await scenario(task="context_compaction")==(overflow,1,0)
    assert await scenario(chat="other")==(overflow,1,0)
    assert await scenario(chat="temp")==(overflow,1,0)
    assert await scenario(short=True)==(overflow,1,0)
    assert await scenario(fail=True)==(overflow,4,0)
    result,calls,writes=await scenario(again=True)
    assert result==overflow and calls==4 and not writes
    result,calls,writes=await scenario()
    assert result.status_code==200 and calls==4 and writes==1
    assert saved==[("mine",uid,{"contextSummary":"checkpoint"},False)]
    result,calls,writes=await scenario(after=True)
    assert result.status_code==200 and not writes
    assert (await scenario(generic))[2]==1
    history["p"]["usage"]["prompt_tokens"]=20
    assert await scenario(generic)==(generic,1,0)
    history["p"].pop("usage")
    assert await scenario(generic)==(generic,1,0)
    assert (await scenario(generic,after=True))[0].status_code==200
    nested=NS(status_code=400,body=b'{"detail":{"error":{"message":"400: Invalid request."}}}')
    assert (await scenario(nested,after=True))[0].status_code==200
    assert await scenario(invalid,after=True)==(invalid,1,0)
    assert rejection(NS(status_code=400,body=b"This model's maximum context length is 8192 tokens"))=="overflow"
    print("verified")

asyncio.run(main())
