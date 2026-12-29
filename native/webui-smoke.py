"""Run inside the PC WebUI container, against a disposable lab-pg target."""
import asyncio
import json
import os
import re
import sys
import uuid

from open_webui.utils.mcp.client import MCPClient


NODE = {
    "work.test.cjs": """require('node:test')('postgres reachable',async()=>{
        const s=require('node:net').connect(5432,'postgres');
        await require('node:events').once(s,'connect');
        s.end();
    })"""
}

# This offline fixture consumes only the two pinned, read-only seed jars.
# Neither the WebUI process nor the laptop needs Java or a local checkout.
GRADLE = {
    "settings.gradle": "rootProject.name='webui-check'",
    "build.gradle": """import java.security.MessageDigest
plugins { id 'java' }
def fixtureJar = { name, hash ->
    def matches = fileTree('/seed/modules-2/files-2.1') { include name }
    def jar = matches.singleFile
    def sha = MessageDigest.getInstance('SHA-256')
    assert sha.digest(jar.bytes).encodeHex().toString() == hash
    return jar
}
dependencies {
    testImplementation files(
        fixtureJar('junit/junit/4.13.2/*/junit-4.13.2.jar',
            '8e495b634469d64fb8acfa3495a065cbacc8a0fff55ce1e31007be4c16dc57d3'),
        fixtureJar('org.hamcrest/hamcrest/2.2/*/hamcrest-2.2.jar',
            '5e62846a89f05cd78cd9c1a553f340d002458380c320455dd1f8fc5497a8a1c1'))
}
test { useJUnit() }
""",
    "src/test/java/smoke/FromChatTest.java": """package smoke;
public class FromChatTest {
    @org.junit.Test public void roundTrip() throws Exception {
        org.junit.Assert.assertNull(System.getenv("DT_WORKER_TOKEN"));
        org.junit.Assert.assertFalse(new java.io.File("/var/run/docker.sock").exists());
        try (var s = new java.net.Socket("postgres",5432)) {
            s.setSoTimeout(5000);
            var out = new java.io.DataOutputStream(s.getOutputStream());
            out.writeInt(8);
            out.writeInt(80877103);
            out.flush();
            int response = s.getInputStream().read();
            org.junit.Assert.assertTrue(response == 'S' || response == 'N');
        }
        System.out.println("execution-id=" + java.util.UUID.randomUUID());
    }
}"""
}


async def run(profile):
    config = next(
        c for c in json.loads(os.environ["TOOL_SERVER_CONNECTIONS"])
        if c.get("type") == "mcp" and c.get("info", {}).get("id") == "dt"
    )
    if config["url"] != "http://dt-gateway:8443/mcp" or config["auth_type"] != "bearer":
        raise RuntimeError("Expected the bundled private dt gateway")
    client = MCPClient(server_name="dt")
    try:
        await client.connect(config["url"], headers={
            "Authorization": "Bearer " + config["key"],
            "X-OpenWebUI-Chat-Id": "fixture-" + uuid.uuid4().hex,
        })
        tools = await client.list_tool_specs()
        available = {tool["name"] for tool in tools}
        if not {"test_targets", "workspace_create", "test_run", "result_read"} <= available:
            raise RuntimeError("The token does not have the required test and result tools")

        async def call(name, args):
            result = await client.call_tool(name, args)
            return json.loads(next(v["text"] for v in result if v["type"] == "text"))

        probe = await call("test_targets", {"probe": "lab-pg", "profile": profile})
        if not probe["probe"]["ready"] or probe["probe"]["checkedRoutes"]:
            raise RuntimeError("Expected an available offline lab-pg target")
        workspace = (await call("workspace_create", {"name": "from-webui"}))["id"]
        common = {"workspace": workspace, "target": "lab-pg"}
        source = GRADLE if profile == "gradle" else NODE
        selector = "smoke.FromChatTest" if profile == "gradle" else "work.test.cjs"
        attempts = 2 if profile == "gradle" else 1
        executions = set()
        for attempt in range(attempts):
            request = {**common, "tests": [selector]}
            if not attempt:
                request["files"] = [
                    {"path": path, "expected_revision": None, "content": text}
                    for path, text in source.items()
                ]
            result = await call("test_run", request)
            for _ in range(120):
                if result.get("state") != "running":
                    break
                await asyncio.sleep(0.5)
                result = await call("test_run", {"workspace": workspace, "job": result["job"]})
            if result.get("outcome") != "passed" or result["counts"]["passed"] != 1:
                raise RuntimeError("WebUI MCP build failed, inspect the test job on the laptop")
            saved = await call("result_read", {
                "id": result["view"], "path": "/cases", "aggregate": "count",
                "where": {"status": "passed"}
            })
            if (saved["value"] != 1 or saved["matchedRows"] != 1
                    or not saved["retainedComplete"] or saved["sourceComplete"]
                    or saved["sourceView"] != result["view"]):
                raise RuntimeError("Retained cases did not match the remote verdict")
            host = result["execution"]["host"]
            receipt = await call("test_run", {**common, "remote_run": host["run"]})
            if (receipt["reportBundle"]["source"] != "coordinator"
                    or receipt["reportBundle"]["sha256"] != host["reportBundle"]["sha256"]
                    or receipt["cleanupPending"] or receipt["code"] != 0):
                raise RuntimeError("Expected a complete verified report on the laptop")
            if profile == "gradle":
                match = re.search("execution-id=([a-f0-9-]{36})", "".join(receipt["reports"]))
                if not match or match[1] in executions:
                    raise RuntimeError("Expected a new JUnit execution ID")
                executions.add(match[1])
                if attempt and (host["uploaded"] or not host.get("gradleCompileHits")):
                    raise RuntimeError("Expected Gradle compilation reuse with no uploads")
        print(json.dumps({"tools": len(tools), "outcome": result["outcome"], "workspace": workspace,
                          "profile": profile, "runs": attempts, "lastUpload": host["uploaded"],
                          "compileHits": host.get("gradleCompileHits")}))
    finally:
        await client.disconnect()


if __name__ == "__main__":
    selected = sys.argv[1] if len(sys.argv) > 1 else "node"
    if selected not in ("node", "gradle"):
        raise ValueError("Choose node or gradle")
    asyncio.run(run(selected))
