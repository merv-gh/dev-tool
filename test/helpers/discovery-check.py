import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from dt_discovery import guarded_discovery


async def check():
    dt = {"info": {"id": "dt"}, "config": {"enable": True}, "key": "secret", "path": "restricted.json"}
    graph = {"info": {"id": "graph"}, "config": {"enable": True}}
    existing = [{"id": "graph", "idx": 0}]
    calls = []

    async def load(servers):
        calls.append(servers)
        if len(servers) == 2:
            return existing
        assert servers == [dt]
        return [{"id": "dt", "idx": 0, "specs": ["one"]}]

    result = await guarded_discovery(load)([graph, dt])
    assert calls == [[graph, dt], [dt]]
    assert result == [*existing, {"id": "dt", "idx": 1, "specs": ["one"]}]
    calls.clear()
    await guarded_discovery(load)([graph, dict(dt, config={"enable": False})])
    assert len(calls) == 1

    async def unavailable(servers):
        if len(servers) == 1:
            raise TimeoutError()
        return existing

    assert await guarded_discovery(unavailable)([graph, dt]) == existing
    existing.append({"id": "dt", "idx": 1, "specs": []})
    calls.clear()
    assert await guarded_discovery(load)([graph, dt]) == existing
    assert len(calls) == 1


asyncio.run(check())
