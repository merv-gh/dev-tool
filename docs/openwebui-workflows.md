# Open WebUI in a large service architecture

Use OpenAPI tool connections for interactive embedded results. Keep `server.publicUrl`
or `DT_PUBLIC_URL` reachable from the chat user's browser; the URL that Open WebUI's
backend uses to call dt can be different. For example, its backend may call
`http://dt:4000`, while the browser opens `http://127.0.0.1:4000/show/<id>`.

For an existing Open WebUI, start the tool stack with `./run.sh --no-webui up -d`.
Default profiles retain the browser, graph, JDK/build runner, test database and
Joern worker, while skipping both the bundled chat and its automatic model setup.
`--tools-only` skips those supporting services too. For persistent selection,
set `COMPOSE_PROFILES=browser,graph,jdk,testdb,semantic` in `.env` and keep using
`./run.sh up -d`. The launcher preserves custom profile selections and explicit
semantic opt-outs. Register the reachable dt OpenAPI URL below and set
`DT_PUBLIC_URL` for browser-visible result links; no internal worker ports need
to be exposed. See [connecting your Open WebUI](../README.md#your-own-open-webui)
for host binding and authentication.

## Production tool budget

Open WebUI setup and `/openapi.json` default to the seven-tool `qwen` profile. Set `LLM_CONTEXT_WINDOW=232000` for a 232k serving window. To switch an existing connection, remove any explicit profile overrides or set `DT_TOOL_PROFILE=qwen`, then rerun WebUI setup. Named OpenAPI URLs keep their selected profile.

For a broader set of tools, use `DT_TOOL_PROFILE=production`. The production connection exposes 18 dt tools including service boundaries, workspace editing, graph investigation, PostgreSQL, Kafka, Elasticsearch, logs and automatic scenarios. Use `tool_search`, `tool_describe` and `tool_execute` to access the remaining enabled operations. Tool profiles preserve permissions. Setup reports the estimated dt schema cost in `contextCompaction.toolBudget`. This estimate uses UTF-8 bytes divided by three and excludes WebUI's own tools, manifest and prompts.

In a clean Open WebUI 0.12.4 instance, a loopback provider captured the outgoing tool definitions and system message. Counts below use o200k_base, compact JSON for the function array and plain system text. They exclude conversation, outputs, provider formatting and client-specific additions. Actual model tokenization varies.

| Profile | Sent functions including WebUI | Tool tokens | System tokens | Share of 232,000 |
| --- | ---: | ---: | ---: | ---: |
| production | 21 | 4,250 | 283 | 1.95% |
| direct | 19 | 3,846 | 6,301 | 4.37% |
| assisted | 10 | 1,471 | 389 | 0.80% |

These Open WebUI measurements predate the addition of service_boundaries. The deferred tool list still contributes to the system prompt. The production profile keeps the long list out of that prompt. A separate raw registry measurement with 344 enabled tools cost about 77,300 tokens before deferral. Avoid registering both the full and production connections on the same model.

A separate Qwen 3.5 2B replay through Ollama used the captured production tool list and system prompt with an 8,192-token window. Ollama reported 5,375 input tokens including the question. The model chose `scenario_run` with the supplied checkout ID. This was a tool-selection test. The live Maven and Gradle tests exercised execution separately.

For a new Spring checkout, run `scenario_run` with just the workspace ID. [Automatic scenarios and limitations](../demo/developer-review/spring.md#run-checks-on-a-clean-repository) describes the generated checks and required shared services.

## Resume a change across chats

For a small model focused on editing, choose `openapi/assisted.json`. Its nine tools cover checkout selection, read, write, investigation, testing, coverage and tool discovery. To install the assisted profile and its instructions in a local test instance with a model served at 8192 tokens, run

```sh
DT_TOOL_PROFILE=assisted LLM_CONTEXT_WINDOW=8192 node cli.js webui-setup \
  --url http://127.0.0.1:3000 --model qwen3.5:2b --dt-url http://127.0.0.1:4000
```

Setup updates the shared dt connection and model settings. Substitute the actual window, model and reachable server URLs. Follow the authentication instructions below on shared installations. Enable forwarded user and chat headers. A missing chat ID cannot identify a previous chat. Check the story returned by `workspace_resume` before relying on continuity.

**If a chat stops responding**, start a new one and ask “Resume my checkout, show the current patch and read the changed files before continuing.” The original chat can stay closed. The default Qwen profile can run the following sequence.

1. Call `workspace_resume({})`. A fresh chat selects a sole checkout. With several checkouts inspect `choices` by repository, ref and last use. For more results pass `nextOffset` as `offset`.
2. If needed, call `workspace_resume({"workspace":"<id>"})`. The selection is private to this chat. The changed-file preview comes from Git and includes untracked files. The last save receipt belongs to this chat and can be older than the current file.
3. Call `tool_execute({"name":"workspace_patch","arguments":{"workspace":"<id>"}})`. This generates a current diff and download. A previous download is a snapshot. Read the files again for their current revisions before editing. A new checkout with `fresh=true` will not contain these edits.

Open WebUI forwards the chat and user IDs with `ENABLE_FORWARD_USER_INFO_HEADERS=true`. Shared checkouts require the same dt principal and matching forwarded user identity. Use separate authenticated credentials for different users on team servers. Forwarded headers alone cannot authenticate a user. Personal installations also find older checkouts with a chat UUID or matching saved session. Older team checkouts without recorded user information remain isolated. Explicit task headers, story-bound tokens and MCP sessions keep their own scopes.

**Private projects** still use `global_context_open` and `global_context_call`. Select the project and checkout in each chat. Disconnect clears the selection without deleting files. Chat messages and private task notes stay separate. Save a handoff in task memory when the next chat also needs the reasoning behind an edit.

| Intent | Tool call |
| --- | --- |
| Recover after compaction | `workspace_resume({})` shows the current selection, last save and unavailable links |
| Inspect a private project | `workspace_resume({"project":"billing"})` |
| Change destination | `workspace_resume({"project":"billing","workspace":"<id>","revision":"<selection revision>"})` using JSON null on the first selection |
| Read | `workspace_read({"workspace":"<id>","path":"Price.txt"})` |
| Save | `workspace_write({"workspace":"<id>","path":"Price.txt","content":"price=20","expected_revision":"<file revision>","binding":"<selection revision>","request_id":"price-001"})` |

Use the revision from the file read for updates and null for creation. A binding also catches a changed selection. Retry an identical selected write with the same request ID to recover its receipt. A replay may have `current:false` when someone edited the file later. On conflict read again and reconcile. An uncertain save requires read-back. Batch validation precedes any file installation. Individual files are replaced atomically. A disk failure during a batch can still leave earlier files installed. The writer lock covers one coordinator process.

**Investigate before editing.** In Workbench enter a topic, schema.table or Class#method under **What does this change affect?**. Click **Trace usage**. In chat try “Who consumes order_created and what is still unknown?” The same `change_investigate` result includes named owners, source locations, graph gaps and follow-up checks. Choose an exact identifier when databases or signatures collide. Check the repository and full commit against retained analyses before following an entry with `what_happens_from` or a value with `where_value_flows`. Static results cannot establish exclusive use or runtime behavior.

For shared library and AOP changes, check **Trace the selected checkout and its libraries** and inspect possible outbound effects. The [Spring walkthrough](../demo/developer-review/spring.md) shows a service method that indirectly triggers Kafka, Postgres and REST calls. Autonomous tasks need a separate investigation turn for each existing production Java or Kotlin file, using the exact path and checkout ID.

**Check the patch.** Open the editor, review the destination, then prepare tests with coverage. For selected checkouts and autonomous changes, new test runs default to coverage. Use `workspace_coverage` for the first missed line or branch and the retained report. A task that writes inline files should run again with no inline files to prove its final tree. Automated task publication requires passing tests on the same HEAD and tree and complete coverage of changed JVM production files. Unsupported production changes and deletions require separate review. The interactive push workflow remains independent.

See the [desktop](../demo/developer-review/workbench.png) and [mobile](../demo/developer-review/mobile.png) walkthroughs and [live test results](../demo/developer-review/README.md#implementation-checks).

## Choose a small starting tool list

The launcher keeps Open WebUI's native Compact action available, with automatic
summaries off by default. Qwen3.8-27B defaults to 262144 tokens; configure the actual
serving window with `LLM_CONTEXT_WINDOW`. Set `LLM_COMPACTION_MODE=auto` to opt into
rolling summaries at 75% of that window. Large dt tool replies become bounded
previews with exact retrieval through `result_read`. Chat history and inline
views remain available. See [context management and recovery](chat-context.md).

Compose passes through `DT_TOOL_PROFILE` when set. It overrides `tools.profile` in config.json. With neither set, the default is `qwen`. Bare MCP and the administrative tool inventory continue to list all enabled tools. Use `/mcp?profile=qwen` for the compact MCP listing.

For testers, connect a model to `openapi/tester.json` (or set `DT_TOOL_PROFILE=tester`). It starts with `checks`, a collection of ready-made scripts copied into `scripts/checks/` on first start: `service` (health, version, ERROR logs, lag), `environment`, `versions`, `table`, `trace`, `capture-data` and `reuse-data`. Their tests fail when a source cannot be reached, never pass. Edit or copy them like any saved script; `scripts.starters: false` skips the copy, and a deleted collection is not re-created.

| OpenAPI path | Starting workflow |
| --- | --- |
| `openapi/semantic-read.json` | Retained Joern questions, exit paths and inline [TLA+ process diagrams](logic-models.md#explain-a-feature-path) ([research and limits](code-joern-reliability.md)) |
| `openapi/code-semantic.json` | Joern question tools plus code and native discovery for composition |
| `openapi/qwen.json` | Seven tools for service boundaries, checkout changes, scenarios and discovery (default) |
| `openapi/production.json` | Eighteen tools including workspace editing, data queries and log search |
| `openapi/direct.json` | Everyday tools by name and discovery for the rest |
| `openapi/tester.json` | Testing by name: `checks`, test data and scratch databases, scenarios, API and UI capture, scripts and suites, workspace tests |
| `openapi/lean.json` | Four discovery tools; retrieve each capability on request |
| `openapi/compact.json` | Find capabilities on demand, then execute exact tools |
| `openapi/lean.json` | Four discovery tools; request more capabilities when needed |
| `openapi/lean-find.json` | Five tools: cached catalog search plus discovery |
| `openapi/investigate.json` | Service/data discovery, health, logs, code and evidence |
| `openapi/testing.json` | Fixtures, scenarios, collections, scratch databases and tests |
| `openapi/develop.json` | Code/workspaces, compile checks and focused tests |
| `openapi/knowledge.json` | Source-neutral knowledge and optional cached documentation |
| `openapi/api.json` | UI/network capture, route discovery, API editing and reusable collections |
| `openapi/all.json` | Every enabled operation |

Start a compact chat with `find` for system names and `tool_search` for capabilities.
`tool_describe` supplies the exact schema; `tool_execute` calls the same enabled
operation with the same validation, tracing and rate limits. Profiles only control
the definitions initially sent to the model. `tools.enable`/`tools.disable` remain
the capability controls. Custom profiles can list `names`, `groups` and name
`prefixes` in `tools.profiles`. Existing profiles retain the eleven core definitions;
set `includeCore:false` on a custom profile to select only its stated definitions.
The opt-in `lean` profiles do this without changing `compact` or its permissions.

Register an existing Open WebUI using its normal setup command:

```sh
node cli.js webui-setup --url http://127.0.0.1:3000 \
  --dt-url http://dt-host:4000 --profile compact --model my-model
```

Setup updates dt's delimited instruction section while preserving other model
system instructions and model metadata. Use a model with reliable native tool
calling. Open WebUI's optional Tool Search can defer more schemas when supported
by the installed version; dt profiles do not depend on that experimental feature.
[Open WebUI tool calling and Tool Search](https://docs.openwebui.com/features/extensibility/plugin/tools/).

## Visualizations are on

Tools return compact model context plus a `view` link. OpenAPI responses carry
`Content-Disposition: inline` and `Location`, so Open WebUI can display the view
inside the chat; keep the link in the answer as a fallback. The existing API/MCP
clients still receive ordinary JSON. Rich UI behavior depends on the client:
custom Pipe functions must preserve embeds instead of discarding them.
[Open WebUI rich UI](https://docs.openwebui.com/features/extensibility/plugin/development/rich-ui/).

Knowledge maps, architecture diagrams, reproduction explorers, scenario runs and
collection reports and API exchanges use dt's sandboxed result-view mechanism. A view is an inspectable
snapshot with no live fetch capability. Changing a knowledge backend does not
change the graph presenter or disable its view. Keep interactive execution in an
explicit trusted tool/client workflow rather than hiding API mutations in a chart.

The API tools also return a separate `client` URL. Link it directly outside the
chat iframe to open `/api-client`, edit a request, explicitly send it, and save a
parameterized script/collection step. Browser capture and API replay share route
evidence, without copying browser cookies. See [the complete workflow](browser-api-workbench.md).

## Knowledge without a required Confluence mirror

Catalogs and passports already establish a useful indexed system graph. Add local
sources individually:

```json
{
  "knowledge": {
    "sources": [
      {"id":"rules","type":"markdown","path":"knowledge/rules"},
      {"id":"domain","type":"json","path":"knowledge/domain.json"},
      {"id":"orders-http","type":"openapi","path":"contracts/orders.openapi.json","service":"orders"},
      {"id":"orders-events","type":"asyncapi","path":"contracts/orders.asyncapi.json","service":"orders","technology":"Kafka"}
    ]
  }
}
```

Contract files are JSON. Convert YAML externally when needed. Normalized JSON uses
the published knowledge-source v1 schema. Arbitrary entity kinds and relation verbs
are supported when their ids and meanings are explicit. AsyncAPI 3 `send`/`receive`
directions are normalized; older versions retain channels and report a direction
gap instead of inventing it.

`knowledge_sync` with a source id refreshes only that source. It retains history
and the last good revision after a failed update, with the failure visible as a
gap. `knowledge_search`, `knowledge_entity`, `knowledge_graph` and `knowledge_verify`
inspect evidence and exact quotes. Cached Confluence text is opt-in via
`includeConfluence:true`; no Confluence credential, mirror or network call is needed
for the default knowledge workflow.

Use exact scoped ids when names collide: two databases' `orders` tables must not
be merged by their display name. Source claims cannot promote themselves to indexed
or runtime proof. These semantics remain the same when retrieval moves to RAG or a
graph/relational/document database; see [the composable architecture contract](composable-architecture.md).

Local queries bound entities, relationship hops, edges, excerpts and result counts.
Truncation and unknown names stay explicit. For a larger independently operated
index, route selected `knowledge_*` tools to a worker using the same versioned
transport instead of embedding its database choices in the client.

For a focused MCP connection, use `/mcp?profile=semantic-read`; bare `/mcp` keeps all enabled tools. Initialization instructions match that connection profile. Open WebUI setup installs the selected profile guidance while retaining existing user instructions; `/api/prompt?profile=semantic-read` exposes the same prompt. Profiles select discovery, never permissions.

Investigation and Postgres notebooks use the same `view` / OpenAPI inline-response
protocol as other visual tools. Their `/play/<id>` players open separately from
the chat, while `url` opens the editor and `sourceView` opens retained JSON.
`tool_execute` forwards the visual result; `code` embeds its latest notebook result
and keeps host-view links. Viewing these snapshots never runs queries or UI/API
actions. See [investigation notebooks](investigation-notebooks.md#inline-visualization-and-standalone-snapshots).


Notebook players provide explicit Run cell / Run from here / Run all controls and
editable code and input values. Opening a player remains read-only until a run
button is pressed. Execution uses the viewer's dt session or an optional in-memory
access token when embedded cookies are blocked. Read-only `/show/<id>` snapshots
and Grafana refreshes never execute cells.

## Service inventory and change review

Use `service_boundaries` for service-wide discovery. Choose a passport service, an exact indexed repository, or a checkout. For a checkout, the tool prepares missing libraries and configured Joern analysis. Poll a running job with the same arguments and its `job`. Set `joern=true` to require matching semantic evidence.

```json
{"repo":"SHOP/orders"}
{"workspace":"orders-dev","limit":30}
{"workspace":"orders-dev","snapshot":"<snapshot from page one>","offset":30}
{"workspace":"orders-dev","compare":"<snapshot before editing>"}
```

The first call enumerates indexed sites, including Kafka producers and consumers, inbound and outbound HTTP, database reads and writes, schedules, library dependencies and possible advice. Results are paged by site. Follow `nextOffset` until null. A comparison reports added and removed sites, including relocations, and marks modified native call-site lines even if the destination stays the same. Edits elsewhere in a method require a separate impact review. `counts` always describes the current inventory. A cached scan checks revision identity before reuse. `timings` reports milliseconds spent preparing and reading the inventory.

Library entries are candidates and may be unreachable. Review `gaps`, inspect `joern` for the retained analyses used, then call `change_investigate` for the exact path or method. A missing code index can leave only the passport. A source scan cannot establish all runtime destinations or prove a negative.

Run the optional local model check with `DT_TEST_QWEN=qwen3.5:2b node --test test/boundaries-qwen.live.test.js`. It presents the seven-tool Qwen profile to Ollama. The test checks the tool and arguments for a repository inventory, a checkout comparison and an automatic scenario. Only the fixture inventory is executed from the model’s choices.

For Qwen3.5:2b use the default WebUI setup or register `openapi/qwen.json` with its instructions. This profile starts with `service_boundaries`, `change_investigate`, `scenario_run`, `workspace_resume` and the three discovery tools. Permissions are unchanged. In a direct Ollama trial, the compact profile used about 1,780 input tokens per prompt. The 18-tool production profile used about 5,050 and the model sometimes combined incompatible scope arguments or added an unintended filter. Token counts exclude Open WebUI extras. Verify the selected scope and result gaps before relying on an answer.
