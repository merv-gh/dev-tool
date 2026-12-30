# dev-tool (`dt`)

[Use your existing VS Code with local dt](docs/vscode.md) to switch checkouts, edit task files and run playbooks. The same extension also runs in [code-server](docs/code-server.md).

[Download the VS Code extension](https://github.com/merv-gh/dev-tool/releases/latest/download/dev-tool-workspaces.vsix) and run **Dev-tool: Set Up Local dt…** with your config folder. For an optional Linux worker, use **Dev-tool: Deploy Worker over SSH…**. See the [desktop guide](docs/vscode.md).

[Single-user runtime](docs/single-user-runtime.md) starts one local MCP tool with `dt --config /path/to/config.json`. Use native builds or attach trusted Linux workers and choose the network provider independently.

[Native executor preview](docs/native-executor.md) runs builds on a Linux PC from a Windows or macOS laptop. Use your original `config.json` and `envs/`. After the first SSH connection, start with `.\executor.ps1` on Windows or `./executor connect` on macOS. [Run tests and check permissions](docs/native-executor.md#run-tests-from-open-webui). The current Compose deployment still uses `./run.sh up -d`.

[Mapping debugger](docs/mapping-debugger.md): inspect service responses beside raw Postgres, Kafka and Elasticsearch results, compare mapped fields, and retain named reproducible notebooks and inline snapshots. Open it from Admin → API client.

Read-only tools that let an AI agent (or you) investigate a microservice environment without guessing:

- **An index of your databases.** Postgres tables, columns, views, functions and procedures with their arguments, and **who uses what**: which services read or write a table (from their code, with file:line), which functions, triggers and views touch it, and what calls a function. Also Elasticsearch mappings, Kafka topics (schemas and sample messages), and Consul services.
- **Service passports.** Static analysis of a Spring service's repo and its internal libraries: HTTP endpoints, Feign and HTTP calls, Kafka in/out, tables and functions used, datasources, dependencies.
- **Semantic code and editable ports.** Retained Joern analyses for Java and JS/TS, exact commit/dependency selection, callers, guarded paths and value slices. Compare branch value flows and edited workspace snapshots with compact model evidence and independent behavior checks. Correct missed ports, field mappings and passport metadata in separate versioned overlays. [Setup and limits](docs/semantic-code.md) · [Branch comparison](docs/joern-branch-comparison.md) · [Entry-to-exit state maps](docs/entry-exit-flow-map.md).

For a focused source/line-to-exit change briefing, paired graphs, explicit path assumptions and retained before/after evidence, use [`semantic_trace`](docs/selected-path-tracing.md). The [seven-case stress lab](demo/flow-stress/README.md) demonstrates conditionals, loops, stream callbacks and inherited internal-library changes. [Discovery and small-model limits](docs/trace-discoverability.md).
- **Task memory.** Context folders keep plans, findings, files and tool results across chats, with discovery by ticket, repository and workspace. Admin includes a file editor and tool scratchpad; no Git repository is needed. [Context tools](#context-durable-task-memory-and-admin-scratchpad).
- **Interactive field guide and self-context.** Admin → Field guide covers investigation workflows, all enabled tool contracts, every native visualization and evidence indices. Read a safe installation briefing or save it as persistent task memory while preserving operator notes. [Start the handbook](docs/handbook/README.md).
- **Click-through investigations.** Admin opens a Workbench with nested Contexts, Services and ticket/task trees. Start at a task to search related notes, workspaces, script collections and indexed service APIs in one library. Browse files, edit notes/source, open branch workspaces, run tests and retain evidence. Indexed pickers, goal discovery, private jobs and optional model help stay nearby. [Task library](docs/task-library.md) · [Object workbench](docs/workbench-explorer.md) · [Guided actions](docs/guided-workbench.md).
- **Executable pages.** Turn a repeated question into a declarative dashboard with typed inputs, metrics, tables and comparisons. Admin → Pages includes service-version, procedure-parity and monitoring starters. Shared definitions, private execution results, explicit refresh/cancel, immutable observations and portable exports. [Page guide](docs/ui-pages.md) · [Editable examples](demo/pages/README.md).
- **Developer studio.** Resume a durable task in a new chat, edit source in an offline editor with a bounded terminal, review exact-SHA Gradle dependency upgrades, and coordinate checkpointed loops, waits and parallel checks. Name saved pages at `/show/<name>`, connect explicit backend API actions and scoped live events, and inspect/export finite TLA+ models with optional coverage. [Guide and screenshots](docs/developer-studio.md) · [Diff and workflow showcase](demo/studio/README.md).
- **Tool capability map.** Every available tool is a node, linked from tasks, services, code, databases and other objects by the questions it answers. Task connects workspace, private context and shared project memory. Select a tool to prepare an editable action, or use `capability_map` for an inline chat snapshot. [Map guide](docs/tool-capability-map.md).
- **Consistent tool output.** Every tool accepts `all:true`; chat replies distinguish full values, previews and truncation. `result_read` expands retained data without replay. `script_search` discovers saved workflows; `test_run` accepts all/changed/named selection. [Inputs, outputs and examples](docs/tool-calling-io.md).
- **Live tools.** Read-only SQL, ES search, the last Kafka messages, health of all services in one call, consumer lag, ELK log search and traces, Bitbucket PRs, Confluence. A headless browser and a code graph are optional.
- **Documentation knowledge.** Incremental Confluence Server/DC and Cloud cache, structured search, exact versioned quotes, entity/provenance graph and a one-call `feature` investigation with C4/sequence diagrams. [Configuration, tools and demo](docs/confluence-knowledge.md).
- **Results you can use.** Tables, dashboards, logs, diffs and passports render as pages; in Open WebUI routine results collapse to a short summary. Expand them inline or open the full view. Failed tests open at the first failure; patch and PR diffs use a searchable folder tree with one file shown at a time. Diagrams and knowledge maps stay open.
- **Reproducible investigations.** Capture related PostgreSQL rows across databases, Elasticsearch documents and Kafka events, inspect tuple/tenant lineage, and save hashed replayable test resources. Start owned native dependencies and check independently observed effects ([capture](docs/reproduction.md), [readiness repairs](docs/readiness-implementation.md)).
- **[Automatic Spring regression checks](demo/developer-review/spring.md#run-checks-on-a-clean-repository).** Call `scenario_run` with a workspace ID alone. Temporary builds compare Git HEAD and candidate effects through Kafka, PostgreSQL and HTTP. No project-specific test code is needed for supported applications. See [production tool budgets](docs/openwebui-workflows.md#production-tool-budget) for the 232k Open WebUI setup.
- **Passport scenarios.** Inspect and bind read state, action inputs and expected effects independently; emulate the bound contract and export the pieces as hashed test resources. Unknown dependencies remain explicit gaps ([guide](docs/scenario-testing.md)).
- **UI-to-database diagrams.** Replay a saved UI state, use its screenshot as a graph node, follow captured API requests through grouped Joern service paths and inspect PostgreSQL fields with editable read-only SQL. Versioned recipes, source-bound corrections and JSON/SVG exports preserve evidence and assumptions ([guide](docs/ui-trace.md)).
- **API client & reusable workflows.** Browse service routes or nested collections, select a cached Consul replica and send through the backend. Mix HTTP, UI steps, Postgres and ClickHouse queries across databases/environments, Elasticsearch, Kafka checkpoints/waits and produces in one editable workflow, with live progress, cancellation and retained results ([guide](docs/browser-api-workbench.md)).
- **Isolated test infrastructure.** Versioned [scenario packages](docs/scenario-runtime.md), [prefilled PostgreSQL templates and private clones](docs/postgres-templates.md), and [collection suites](docs/collection-suites.md) expose preparation, execution, inspection, assertions and cleanup as separate tools.
- **Composable Open WebUI tools.** The default `qwen` profile starts with seven tools for workspace continuity, service boundaries, impact analysis, automated scenarios and tool discovery. Choose `direct` for more tools by name. Versioned JSON contracts let you replace individual implementations. Markdown, JSON, OpenAPI and AsyncAPI knowledge sources update independently; Confluence is optional ([Open WebUI](docs/openwebui-workflows.md), [architecture](docs/composable-architecture.md), [implementation status and limits](docs/platform-implementation-status.md)).
- **Developer challenge verification.** [28 mapped scenarios](docs/developer-scenarios.md), independently graded fixes, Node/JVM red/green execution, scoped column lineage, reviewed targets, exact differential checks and [isolated task evaluation](docs/task-model-evaluation.md). [Implemented readiness repairs](docs/readiness-implementation.md) distinguish correct fixes, supported tool execution and actual model/deployment evidence.
- **[Service overview](docs/service-overview.md)** at `/admin#overview` shows cached health, candidate REST, Kafka and PostgreSQL connections, and the internal library sites behind them. Start a task workspace, run tests and inspect changed-line and branch coverage.
- **`/admin`.** Watch what is indexed, refresh all or one source, browse objects and their usages, edit config and notes.

It plugs into **Open WebUI** (bundled, or one you already run) or any **MCP client** (Claude Code, Cursor, ...). The tool server runs as a single Node process with its dependencies bundled; optional containers provide browser, build and semantic analysis services.

Jenkins builds and draft PR review loops: [configuration, waits, revision proof and explicit chat compaction](docs/ci-review-loop.md).


Explore this repository itself in **Admin → Self-reflection**: source-backed lifecycle/Joern hierarchies, finite TLA+ checks, sampled OpenTelemetry overlays, and an editable API explorer for every authorized tool. [Guide and screenshots](docs/repository-reflection.md).

## Current capabilities and deployment

**Task desk** (`/tasks`, linked from Admin) runs persistent autonomous research
and change tasks through the web UI. Leave it gathering Confluence/repository
evidence overnight, retain memory across chats/restarts, and authorize admins to
publish checkpoints into global project context. Change mode adds checked-tree
task-branch/draft-PR publication and durable CI/review waits.
[Task harness guide, limits and verification](docs/task-harness.md).

Start with the [operator guide](docs/operator-guide.md): deployment profiles,
capacity, authentication, approved plugins, monitoring, backup and release checks.
**Local mode** preserves existing installations. Explicit **team mode** requires
credentials even on a trusted network, supports principal/task isolation and
optional environment/tool grants, and verifies remote-plugin hashes before load.

Cached catalog search and detected usage have paginated, retained SQLite
generations; refreshes stream the compatible text catalog and preserve published
history. Separate bounded read workers keep searches independent of indexing.
The target is ten environments, one million catalog objects and fifty active
sessions. [Measured capacity evidence](docs/benchmarks/catalog-scale.json) states
its actual host and workload; it is not a guarantee for arbitrary installations.

Aggregate operational metrics work independently of opt-in task tracing. Existing
OTLP export and upstream W3C context remain available. `./run.sh --observability up -d`
adds a local Collector, Prometheus and read-only Grafana dashboard.
[Tracing, metrics and coverage](docs/observability.md).

## Known limitations and roadmap

The supported team topology has **one coordinator**, local SQLite storage and
optional workers. Horizontal failover, public multi-tenant hosting, OAuth delivery
and new Python/Go semantic engines remain follow-up milestones. Generic text
search and language-neutral HTTP adapters already exist; they do not imply
semantic support for every stack. See [known limitations](docs/known-limitations.md)
and the [roadmap](docs/roadmap.md).

Research for model-operated Spring services with fast disposable dependencies,
branch comparisons and debugging is in
[ephemeral service environments](docs/ephemeral-service-environments.md).
The [implemented supervisor and tool guide](docs/service-environments.md) covers
persistent leases, application.properties/env exports, API/data inspection and
Java breakpoints in **Admin → Service environments**. Native-stack validation
requires the deployment's reachable Docker daemon and compatible images.

## Release verification

The [implementation verification record](docs/benchmarks/team-readiness.json)
includes local results and the hosted checks still required before release.

[CI workflows](.github/workflows/ci.yml) cover Node 22/24, bundle/chart/docs checks,
coverage, disposable PostgreSQL and browser workflows. Deep verification adds
native PG/Kafka/ES, JVM, Joern and scale jobs; required groups reject skipped tests.
Tag builds require deep verification before emitting an attested artifact and SBOM.
The [tool verification inventory](docs/benchmarks/tool-verification.json) gives
schema/test references, while [source/lifecycle coverage](docs/benchmarks/test-coverage.json)
records actual execution and unmeasured files. Historical scenario counts remain
dated evidence. New workflows still need a successful hosted run on the candidate
commit before they establish release confidence.

![A question in Open WebUI answered with dt: who writes sales.orders, as an embedded table](docs/screenshots/chat-usage.png)

```
client ──(OpenAPI / MCP)──> dt :4000 ──read-only──> Postgres, Elasticsearch, kafka-ui, Consul, ELK, Bitbucket, Confluence, Jira
                              │
                              └── cache/<env>/  (index: catalog.txt, pg/<db>.json, pg/_usage.json, ...)   passports/   repos/
```

## Install

One command clones dt to `~/.dev-tool`, creates a config folder at `~/dt` from the examples, and starts it:

```bash
curl -fsSL https://raw.githubusercontent.com/merv-gh/dev-tool/main/install.sh | sh
```

```bash
curl -fsSL https://raw.githubusercontent.com/merv-gh/dev-tool/main/install.sh | sh -s -- --home ~/work/dt --tools-only
```

Use `--no-webui` instead of `--tools-only` to install the supporting browser, graph, build, test database and Joern services for an existing chat instance.

| Option | Default | |
| --- | --- | --- |
| `--home DIR` | `~/dt` | config and data: `config.json`, `.env`, `notes.json`, `plugins/`, `scripts/`, `cache/`, `repos/`, `passports/` |
| `--tools-only` | off | only the dt tool server, for an Open WebUI or MCP client you already run |
| `--no-webui` | off | dt and configured supporting services, skipping bundled Open WebUI and its model setup |
| `--dir DIR` | `~/.dev-tool` | where the code goes |
| `--ref REF`, `--no-start` | `main` | branch or tag; install without starting |

Run it again to update. The config folder is never overwritten. After the first run, fill in `~/dt/.env` (passwords, tokens) and `~/dt/config.json` (or edit it on `/admin`), then press **Refresh everything** on http://127.0.0.1:4000/admin.

Day to day:
```bash
~/.dev-tool/run.sh --home ~/dt up -d      # start or update (add --tools-only for just dt)
~/.dev-tool/run.sh --home ~/dt logs -f dt
~/.dev-tool/run.sh --home ~/dt down
```

### What runs

dt runs the checked-in `dist/dt.js` bundle in the stock `node:22-bookworm` image, with `dist/` mounted read-only. The semantic worker builds a small runtime layer over the pinned Joern image; its scripts are vendored in the bundle. Pick another Node image with `DT_NODE_IMAGE` (it needs `git` for passports).

Your existing update command works: `git pull && ./run.sh up -d`. The launcher includes `semantic` even in older nonempty `.env` profile lists, creates its shared token once, supplies its internal URL, builds updated worker layers, and recreates Node services when the bundle changes. Existing config and tokens are retained. `--no-semantic` or `DT_SEMANTIC_ENABLED=0` opts out; `--tools-only` or an explicitly empty `COMPOSE_PROFILES` disables optional services.

`COMPOSE_PROFILES` in `.env` picks the optional parts (all enabled by default):

| Service | Profile | What |
| --- | --- | --- |
| `dt` | always | the tool server: OpenAPI `/openapi.json`, MCP `/mcp`, result pages, `/admin` |
| `webui` + `setup` | `webui` | Open WebUI, with the agent prompt and tools set on every model |
| `browser` | `browser` | Playwright MCP: open pages, click, type, screenshot. Logins come from `browser.sites`. dt also drives it for saved scripts and route discovery |
| `graph` | `graph` | [code-review-graph](https://pypi.org/project/code-review-graph/) over the fetched repos |
| `jdk` + `runner` | `jdk` | JDK/Maven and an authenticated build runner for tests and Testcontainers |
| `testdb` | `testdb` | Throwaway Postgres for isolated tests |
| `semantic` | `semantic` | Joern worker with retained CPGs and bounded parse/query jobs; [resource settings](docs/semantic-code.md#enable) |

### Without Docker
```bash
DT_HOME=~/dt node dist/dt.js sync      # index the first env (Node 22+, nothing to install)
DT_HOME=~/dt node dist/dt.js serve     # http://127.0.0.1:4000 (add --lan to listen on all interfaces)
```
From the sources instead: `npm ci`, then `node cli.js …`. After changing them, `npm run build` rebuilds `dist/` (a test fails while it is stale).

The development loop has `npm run test:local`, `npm run test:changed -- --list`, targeted `npm run test:files -- lib/fastrun.js`, and `npm run bench:dev`. Final verification stays `npm run build && npm test`. Run `node demo/reproduction.js` for an isolated related-data example.

## Plug it in

### Your own Open WebUI

For small models, see [resume a change across chats](docs/openwebui-workflows.md#resume-a-change-across-chats) for the opt-in assisted profile, project checkout picker, dependency tracing and coverage checks.

Long investigations use an explicit native Compact action and bounded tool previews;
full evidence remains retrievable with `result_read`. Set `LLM_CONTEXT_WINDOW`
to your model server's actual limit. See [chat context and recovery](docs/chat-context.md).

Start dt and its supporting services without launching another Open WebUI:

```bash
./run.sh --no-webui up -d
./run.sh --no-webui ps
```

With the default profiles this starts `dt`, the browser, graph, JDK/build runner, scratch Postgres and Joern worker, plus their initialization jobs. The flag removes only the `webui` profile, which contains both `webui` and `setup`; it preserves other configured profiles and the `--no-semantic` opt-out. `--tools-only` starts just dt instead. An explicitly empty `COMPOSE_PROFILES` remains empty.

To keep using plain `git pull && ./run.sh up -d`, set `COMPOSE_PROFILES=browser,graph,jdk,testdb,semantic` in `.env`. If this Compose project already has a bundled chat running, stop it once with `./run.sh stop webui setup`; excluding its profile does not stop an existing container. Its data volume is preserved.

1. Make dt reachable from Open WebUI. If they run on different hosts, set `DT_API_KEY` in `.env`, and set `DT_BIND=0.0.0.0` and `DT_TRUST_NETWORK=0`.
2. Register dt as a tool server: Admin Settings → Tools → add an **OpenAPI** connection at `http://<dt-host>:4000` with ID `dt`, path `openapi.json?deferred=1` and bearer auth with the key. Enable native tool search with a deferral threshold of zero before using this path. Use plain `openapi.json` for clients without deferred tools. Or let dt do it, along with the system prompt and tools for each model:
   ```bash
   node cli.js webui-setup --url https://chat.example.com --key <open-webui-admin-api-key> \
     --dt-url http://<dt-host>:4000 --dt-key <DT_API_KEY> [--model model-a,model-b]
   ```
3. Set `DT_PUBLIC_URL` (or `server.publicUrl`) to the address of dt that users' browsers can reach. Tables and dashboards are embedded from there.

The OpenAPI connection provides dt's browser, build and semantic workflows through the tool server; their internal service ports do not need to be published. For separate users and chats, enable `ENABLE_FORWARD_USER_INFO_HEADERS=true` in the existing Open WebUI and configure dt's authenticated identities as described in [runtime administration](docs/runtime-administration.md). Starting with `--no-webui` does not modify the existing chat; the optional `webui-setup` command above deliberately registers tools and updates model instructions.

The system prompt is at `GET /api/prompt` ([lib/agent-prompt.md](lib/agent-prompt.md)) if you'd rather paste it yourself.

### MCP clients
```bash
claude mcp add --transport http dt http://127.0.0.1:4000/mcp
```
For other clients, use the Streamable HTTP URL `http://<host>:4000/mcp`, with `Authorization: Bearer <DT_API_KEY>` when a key is set. The server sends the agent prompt as MCP `instructions`.

### Scripts and CI
Call any tool with `POST /api/tool/<name>` (JSON arguments) or `node cli.js tool <name> '<json>'`.

## Configuration

Two files in the config folder:

- **`config.json`**: the structure. It holds environments, integrations, tools and browser sites ([config.example.json](config.example.json)), and is editable on `/admin`. Write `${NAME}` (or `${NAME:-default}`) wherever a value is secret.
- **`.env`**: the values. It holds passwords, tokens and URLs with credentials, plus compose settings ([.env.example](.env.example)).

```json
{
  "envs": {
    "dev": {
      "postgres": { "orders": "${DEV_ORDERS_DB_URL}", "billing": "${DEV_BILLING_DB_URL}" },
      "clickhouse": {
        "analytics": { "url": "${DEV_CLICKHOUSE_URL}", "user": "${DEV_CLICKHOUSE_USER}", "password": "${DEV_CLICKHOUSE_PASSWORD}" },
        "archive": "${DEV_ARCHIVE_CLICKHOUSE_URL}"
      },
      "elasticsearch": { "hosts": ["http://es-dev:9200"], "user": "${DEV_ES_USER}", "password": "${DEV_ES_PASSWORD}" },
      "kafkaUi": "http://kafka-ui-dev:8080", "schemaRegistry": "http://schema-registry-dev:8081", "consul": "http://consul-dev:8500",
      "logs": { "hosts": ["http://elk-dev:9200"], "index": "logs-*", "kibana": "http://kibana-dev:5601" }
    }
  },
  "bitbucket": { "url": "https://bitbucket.example.com", "token": "${BITBUCKET_TOKEN}" },
  "passports": { "internalGroups": ["com.example.libs"] },
  "tools": { "disable": ["confluence"], "plugins": [], "custom": [] },
  "browser": { "sites": { "crm": { "url": "https://crm.dev.example.com/login", "secrets": ["CRM_USER", "CRM_PASSWORD"],
                               "links": { "order": "/orders/<orderId>", "customer": { "path": "/customers/<id>", "description": "profile, orders, tickets" } } } } },
  "server": { "publicUrl": "http://127.0.0.1:4000", "apiKey": "${DT_API_KEY}" }
}
```

Saving `config.json` (on `/admin`, or in an editor) applies it without a restart. Each `logs.fields` entry maps a field name, with ECS names as the defaults.

**ClickHouse.** Put HTTP(S) endpoints and credentials in `.env`. Use a dedicated account with SELECT access to the intended data and metadata. The `db` argument selects a key under `envs.<environment>.clickhouse`. Each entry accepts either a URL like `https://reader:password@host:8443/analytics` or the object shown above. The database defaults to the URL path or the key if the path is empty. Set `database` explicitly to use a different physical name and keep the URL path as a proxy prefix. Use `defaultClickhouseDb` on the environment to choose a default key. Otherwise the first configured key wins. Database keys select connections. Restrict access to other databases through server grants.

```sh
node cli.js tool clickhouse_databases '{"env":"dev"}'
node cli.js tool clickhouse_schema '{"env":"dev","db":"analytics","q":"events"}'
node cli.js clickhouse "SELECT number, number * number AS square FROM numbers(10)" --env dev --db analytics
node cli.js tool clickhouse_query '{"env":"dev","db":"analytics","sql":"SELECT number FROM numbers(10) WHERE number >= {start:UInt64}","params":{"start":5}}'
```

Open **API client → Database inspector → ClickHouse** to browse the live schema, edit a SELECT, run it and [save it in a workflow](docs/browser-api-workbench.md). The inline table supports filtering, sorting, export and data bars for numeric columns. **Edit query** prepares the query in Workbench for review. Keep secrets out of SQL and parameter values because result snapshots and investigation recipes retain them.

The client uses HTTP POST with `readonly=1`, a 60-second timeout and a maximum of 10,000 rows or 1 MiB. Supply one read statement without SETTINGS, FORMAT or OUTFILE. Use `max_rows` to lower the cap and `limit` to adjust the preview. When `truncated` is true, `total` counts retained rows only. Named parameters bind scalar values through the [ClickHouse HTTP interface](https://clickhouse.com/docs/interfaces/http). Pass large integer identifiers as strings. The `clickhouse` tool group and `/openapi/clickhouse.json` expose the three tools.

**Read-only Jira.** Put `JIRA_URL=https://jira.example.com` and `JIRA_TOKEN` in the config folder’s `.env`. Include the Jira context path if applicable. Use a Data Center personal access token or, for Cloud, set `JIRA_USER` to the account email and use its API token. The optional `jira` object accepts `url`, `token`, `user` and `type` (`server` or `cloud`). The configured account determines visibility. Use a dedicated account with browse permissions and restrict who can run the group.

```sh
node cli.js tool jira_search '{"query":"refund timeout"}'
node cli.js tool jira_search '{"jql":"project = PAY AND statusCategory != Done ORDER BY updated DESC"}'
node cli.js tool jira_ticket '{"ticket":"PAY-123"}'
node cli.js tool jira_comments '{"ticket":"PAY-123","start":0,"limit":10}'
node cli.js tool jira_links '{"ticket":"PAY-123"}'
node cli.js tool jira_prs '{"ticket":"PAY-123"}'
node cli.js tool jira_attachment '{"ticket":"PAY-123","id":"12345"}'
```

Ticket tools also accept a browse link on the configured Jira site. Search with `tool_search` in Open WebUI or use `/openapi/jira.json` for the six reads. Profiles affect discovery. To disable the group use `tools.disable: ["jira"]`. The connector only makes GET requests to fixed Jira routes. It blocks redirects, never follows arbitrary links, and checks attachment membership on the specified ticket before reading content. Treat ticket text and attachments as untrusted data.

Use `nextStart` as `start`, Cloud search’s `nextCursor` as `cursor`, or `nextOffset` as `offset` for long text. For long comments pass the comment `id` too. Attachments are limited to 8 MiB. Binary files support `format:"base64"` with byte offsets. The tool does not interpret PDFs, office documents or screenshots. PRs come from the description, remote links and available Bitbucket development data. Check warnings for unavailable panels. Matching Bitbucket URLs include suggested `bitbucket_pr` arguments for a separate authorized read.

**Browser logins.** List the secret names under `browser.sites`, with their values in `.env`. dt writes only those names and values to `cache/browser.env`, and only the browser container mounts that file. The model types the name (`CRM_PASSWORD`), Playwright fills in the value, and it shows up as `<secret>CRM_PASSWORD</secret>` in everything returned.

**Site map.** `links` under a site are short direct URLs (relative to the site URL, or absolute), with `<param>` placeholders. The model gets them from `browser_sites` and `find "site:"`, and opens `/orders/<orderId>` straight away instead of clicking through menus; `site_url` fills in the params.

**Coming from the older layout** (`envs.json` + `.env.<env>` + `.env.personal` + `.env.browser`)? It still works. `node cli.js migrate-config` writes `config.json` + `.env` from it, with per-env secrets prefixed (`DEV_DATABASE_URL_ORDERS`) and plain values inlined; check both files, then delete the old ones.

| Variable (environment or `.env`) | Default | |
| --- | --- | --- |
| `DT_HOME` | the repo folder | the config folder (`run.sh --home` sets it) |
| `DT_API_KEY` | unset | If set, required from untrusted clients (`Authorization: Bearer`, or open `/admin?key=` once for a cookie) |
| `DT_TRUST_NETWORK` | `1` in compose | Trust every client that can reach the port. Compose binds it to `DT_BIND` (127.0.0.1) |
| `DT_PUBLIC_URL` | `server.publicUrl` | Base URL of result links and embeds, as the user's browser sees it |
| `DT_TOOLS` | `tools.enable`/`disable` | Override as a list, e.g. `all,-confluence,-browser` |
| `DT_RATE_PER_SEC` | `server.ratePerSec` = 4 | Live requests start 250 ms apart per system and environment by default. Set `0` to disable pacing. |
| `DT_CLICKHOUSE_QUERY_TIMEOUT_MS` | `timeouts.clickhouseQueryMs` = 60000 | ClickHouse query and schema requests |
| `DT_PG_QUERY_TIMEOUT_MS` | `timeouts.pgQueryMs` = 60000 | Per statement for `pg_query` and SQL tools |
| `DT_PG_INDEX_TIMEOUT_MS` | `timeouts.pgIndexMs` = 120000 | Per catalog query when indexing a database (big databases need minutes) |
| `DT_CATALOG_SYNC_WAIT_MS` | `timeouts.catalogSyncWaitMs` = 50000 | How long `catalog_sync` waits before answering "running" with a job id |
| `DT_BROWSER_MCP` | `browser.mcp` (compose: `http://browser:8931/mcp`) | Playwright MCP that dt drives for scripts and route discovery |
| `COMPOSE_PROFILES`, `DT_BIND`, `DT_PORT`, `WEBUI_PORT`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | | compose settings |

## Runtime and task isolation

Admin's **Runtime** tab shows parent/child executions, cancellation and cleanup, jobs, traces, paged operational metadata with revision-checked annotations, config generations, scheduler limits, and code engine capabilities. **Requests & models** adds a searchable metadata journal with purpose, response status, latency, reported token usage and failure breakdowns. Tool/model helpers are captured independently of tracing; optional `/model/v1` routing observes external chat traffic. [Coverage and gateway setup](docs/observability.md#requests-and-model-activity). Its scratchpad executes editable tool arguments and renders the resulting native views.

Configure `server.accessTokens` for separate principals and send `X-DT-Story` for each chat or task. Mutable folders, handles and histories are scoped to that pair; shared infrastructure catalogs stay reusable. `code_start`, `code_wait` and `code_cancel` support resumable observations without repeating tool effects. Node code keeps direct `fetch`; optional QuickJS handles pure transforms. See [runtime administration and token setup](docs/runtime-administration.md) and [metadata storage](docs/operational-metadata.md) for boundaries, limits, persistence and backup.

### When tools disappear

Check `GET /health` for the HTTP process and `GET /ready` for the tool registry. A 503 from readiness includes a reason. Check the actual OpenAPI URL with the same profile and credentials as the client to diagnose access issues. Compose waits for readiness before starting Open WebUI. Slow optional plugin downloads can finish after discovery. Refresh the schema to pick up newly installed tools.

Run `docker compose logs dt webui` and look for `tool-server` events in `cache/logs/dt.log`. These record readiness changes, failed and restored discovery, listener closure, shutdown signals and exits. For abrupt kills check Docker's exit code and OOMKilled flag since the process cannot log SIGKILL. The bundled WebUI recovery shim retries a missing dt schema once with the same connection settings. It never replays tool calls.

## Add tools at runtime

All of this lives under `tools` in `config.json` and reloads on save (or **Reload tools** on `/admin`), with no restart. Open WebUI picks up new tools the next time it loads the tool list. Definitions that are invalid are shown on `/admin` and skipped, and the other tools keep working.

**From config, no code.**
- An **SQL tool** runs read-only SQL with `:named` parameters bound by the driver.
- An **HTTP tool** calls an API with `{path}` parameters; the remaining parameters become the query string or the JSON body.
- Both return tables (`rows` picks the array inside an HTTP response).

```json
"custom": [
  { "name": "orders_by_status", "type": "sql", "env": "dev", "db": "orders",
    "description": "Latest orders with a given status.",
    "sql": "select id, customer_id, total from sales.orders where status = :status order by created_at desc limit :limit",
    "params": { "status": { "required": true, "enum": ["new", "paid", "shipped"] }, "limit": { "type": "integer", "default": 50 } } },
  { "name": "ci_builds", "type": "http", "description": "Recent CI builds of a service.",
    "url": "https://ci.example.com/api/projects/{service}/builds", "headers": { "authorization": "Bearer ${CI_TOKEN}" },
    "params": { "service": { "required": true }, "branch": {} }, "rows": "builds" }
]
```

**Plugins (JavaScript).** Each plugin is one file exporting tools ([plugins/README.md](plugins/README.md)). They can come from:
- `plugins/*.js` in the config folder, which load automatically;
- a path, a URL, or `github:owner/repo/path.js@ref`, listed in `tools.plugins`.

```json
"plugins": [
  "plugins/pg_activity.js",
  "https://example.com/dt/jira.js",
  { "url": "github:you/dt-plugins/jira.js@v1.2.0", "sha256": "…" }
]
```
Remote plugins are downloaded once into `cache/plugins/`; **Update plugins** on `/admin` downloads them again. A `sha256` pin refuses a file that changed. Plugins run inside dt with its access, so only load code you trust, and pin what you don't control.

### Explain one feature path with TLA+

Run `node cli.js tool tla_path '{"demo":true}'` for a checkout example. Open the returned `view` or call the tool from Open WebUI for an inline diagram. Switch between **Control flow**, **Data flow** and **Side effects** at the same source step. Expand code between calls, trace a variable or compare branches. **Map** opens the zoomable TLA+ canvas. Each group or call maps to one action in the downloadable TLA+ module.

Use [a list of steps or a retained Joern entry](docs/logic-models.md#explain-a-feature-path) to draw your own path. For a [checkable feature coverage report](docs/logic-models.md#check-feature-coverage), add `workspace` after running `test_run` with `coverage:true`. The diagram links changed lines to Joern paths, JaCoCo instructions and branches. Set `tlc:true` to run the exported invariant.

![Inline TLA+ order path with service, Postgres and Kafka calls](docs/screenshots/sample-tla-path.png)

### Trace an entrypoint to its exits

Pick a retained Joern analysis with `which_analyses_exist`, then run

```sh
node cli.js tool entry_exits '{"analysis":"<id>","entry":"quote"}'
```

For a service with internal libraries, supply its pinned `revisionSet` from `semantic_index` instead of `analysis`. Use a method name, canonical method ID or ingress port ID. Add `signature` for overloaded methods. If a job is running, poll with `{"job":"<job-id>"}`. An existing single-entry flowmap job can also be reused.

For large responses, open **Fields** and select **Varying only**. Each row summarizes the return paths in order. Colors distinguish candidate sources within a field. Gray means no write was resolved on that path. Select a field to compare expressions and shared guards, then pick a path to inspect the code. **Effects** groups calls by destination across all paths, including throws. Field names come from setters, direct assignments and builder calls. Constructor arguments retain their positions when names are unavailable.

Expand nested objects or search by a full field path such as `shipping.address.city`. Literal lists use positions such as `items[0].price`. Each field variant groups paths by the order and sources of their effects, keeping repeated calls and paths with no recorded effects distinct. Input and output links follow candidate data edges. A shared source is a common producer. “Same path” only establishes co-occurrence. Shared runs of four or more steps collapse when they appear once, consecutively and in order on all paths to the same exit. Expand them to check the original lines.

Nested fields are bounded to 16 levels and 512 recorded writes per path. Cyclic references, truncated expressions and unresolved setters appear in gaps. Dynamic indices, arbitrary collection operations, getters with custom logic and runtime serialization can change the actual output.

Each path shows assumed predicates, ordered effects, input names and the return or throw expression. Follow step IDs in `sites` or open `view` for the flattened code, SQL, bindings and repository lines. `mapView` retains the underlying Joern evidence. Bitbucket links require a configured URL and a pinned revision. Workspace edits keep local file and line references. Request `all:true` for the full retained report.

The report lists static candidates. Name and expression matches supplement Joern reaching definitions and are labeled separately. SQL functions are inferred from retained native statements. Method-scoped boundaries have no proven position. Dispatch, aliasing, implicit exceptions, catch/finally routing and runtime feasibility can remain unresolved. The traversal bounds loops, recursion, 40 methods, 400 states and 128 paths. Inspect `gaps`, `truncated` and `omittedPaths` before drawing conclusions about missing effects.

## The index

`sync` (or `catalog_sync`, or /admin) reads each source once and caches it in `cache/<env>/`:

- **Postgres, one round trip per query kind per database:**
  - tables, views and materialized views, with columns, constraints (FK targets resolved) and indexes
  - functions and procedures: arguments with name, type and mode, defaults, result, language, volatility, body
  - view dependencies
  - triggers
- **Elasticsearch:** mappings and a few sample documents.
- **Kafka:** topics, Schema Registry schemas and the last messages, with field paths.
- **Consul:** services and their instances.

The **usage index** (`cache/<env>/pg/_usage.json`) is rebuilt after every sync or passport build, with no network. Each edge is "user → role → object", with evidence:

| From | Edges |
| --- | --- |
| database | views → `selects` / `calls`; function bodies → `read` / `write` / `calls`; triggers → `executes` / `trigger`; FKs → `references` |
| code (passports) | services → `read` / `write` / `owner` (migrations) / `entity` / `repository` (JPA) / `calls` (SQL `fn(...)`, `@Procedure`, `SimpleJdbcCall`), with file:line |

Unqualified names resolve the way `search_path` would: the function's own schema, then `public`, then a unique match; anything else is marked `ambiguous`. Code usages only point at the databases a service's datasource connects to. Tables named in code but missing from every synced database are kept, flagged `not_in_db`.

`find` searches `catalog.txt`, one line per object. Postgres lines carry their users, so `find pg: order-service` lists the tables that service touches:

```
pg orders sales.orders ~120000: id bigint, status text, ... | used by: svc order-service(read,write,owner); fn sales.audit(trigger); view sales.open_orders(selects); fk sales.order_items(references)
pgfn orders sales.order_total(p_id bigint, p_tax boolean DEFAULT false) -> numeric [function plpgsql] | used by: svc billing-service(calls); proc sales.close_order(calls)
es orders-v2 [orders] 1200: id keyword, status keyword, ...
kafka order_created 5300 schema:AVROv3: id, status, items[].sku
consul order-service 2/2: 10.0.0.5:8080, 10.0.0.6:8080
svc order-service SHOP/order-service@a1b2c3d4e5: consumes payment_results; produces order_created; tables sales.orders, ...; endpoints 7
```

| Question | Tool |
| --- | --- |
| Exact names, where something lives | `find` |
| Table or view definition, plus who uses it | `pg_table` |
| Function definition (arguments, body), what it touches, what calls it | `pg_function` |
| "Who writes this table?", "what calls this function?", "what does this service touch?" | `pg_usage` (`direction=uses` for the last one) |
| Topics, tables, functions, paths across services and DB objects | `who_uses` |
| A service's full picture | `passport` |
| Column/table readers and writers across cached repos, libraries and SQL routines | `data_readers`, `data_writers` |
| API-to-column paths through libraries, procedures, Kafka and ES | `data_trace` (static access topology with explicit gaps) |

All of this is regex-level analysis of SQL text and code, with evidence for every finding. Dynamic SQL built at runtime is not seen.

[Data access indexing](docs/data-lineage.md) covers custom aliases/reviewed links, substring candidates, background refresh and retained generations. The [runnable demo](demo/data-lineage/README.md) shows compact inline evidence and vertical paths; ORM inference and object mutation remain separate from persisted SQL access.

## Saved scripts

Repeatable actions, saved as JSON in `scripts/` of the config folder; folders are collections (`scripts/orders/support/refund-check.json` is `orders/support/refund-check`). The agent saves one with `script_save` after doing a task by hand, finds it with `script_list`, and runs it with `script_run`; people organize, edit and run them on `/admin` (**Scripts**).

**Ready-made checks.** On first start dt copies the `checks` collection (from `lib/starter-scripts/checks/`) into `scripts/checks/`; in the chat it is one tool, `checks`, that runs a check by name:

| Check | What it does | Tests |
| --- | --- | --- |
| `service` | Consul health and version per instance, ERROR logs in a window grouped by message, its consumer lag | every instance passing, no errors, lag ≤ `maxLag` |
| `environment` | unhealthy services, Elasticsearch indices not green, lagging groups, ERROR logs per service | all four |
| `versions` | one service's version and commit in `env` and `compare` | a version found in each |
| `table` | definition, row count and sample rows for `where`, who reads and writes it (file:line) | |
| `trace` | every service that logged an id, then the timeline of its first trace id | the id is in the logs |
| `capture-data` | related rows from one root row, captured read-only and masked, validated, exported to `src/test/resources/dt-fixtures/<name>` | rows captured |
| `reuse-data` | an immutable scratch-Postgres base from that fixture; with `tests`, runs them on a fresh copy | tests pass |

A source that cannot be reached fails its test instead of passing it. They are ordinary scripts: edit or copy them, run many with a collection suite. dt never overwrites them or re-creates a deleted collection; `scripts.starters: false` in config.json skips the copy. The `tester` profile (`DT_TOOL_PROFILE=tester`, or `openapi/tester.json` per connection) gives a model these checks plus test data, scratch databases, scenarios, API and UI capture, scripts and suites by name.

```json
{
  "description": "Open an order in the back office and check its payment",
  "params": { "orderId": { "required": true }, "env": { "default": "dev" } },
  "steps": [
    { "tool": "pg_query", "args": { "env": "{{env}}", "sql": "select status from sales.orders where id = {{orderId}}" }, "as": "order" },
    { "script": "crm/login" },
    { "open": "crm.order" },
    { "browser": "snapshot", "as": "page" },
    { "browser": "click", "args": { "element": "Payments tab", "ref": "e12" }, "optional": true }
  ]
}
```

A step is one of:

| Step | |
| --- | --- |
| `{"tool": "pg_query", "args": {…}}` | any dt tool |
| `{"script": "crm/login", "params": {…}}` | another script, nested up to 5 deep |
| `{"open": "crm.order"}` | a site link; its `<orderId>` comes from the params |
| `{"browser": "click", "args": {…}}` | any Playwright MCP tool (`click`, `type`, `snapshot`, …) |
| `{"wait": 2}` | seconds, or a text to wait for |
| `{"set": {"folder": "in/{{date:YYYYMMDD}}-{{hex:8}}"}}` | compute values once, use them as `{{folder}}` |
| `{"transform": "{{doc.text}}", "replace": [{"find": "ORD-\\d+", "regex": true, "with": "ORD-{{rand:6}}"}], "json": {"items.*.id": "{{uuid}}"}}` | rewrite a document; each distinct match gets one new value, so an id that appears five times is replaced the same way five times |
| `{"http": "POST https://…/imports", "body": {…}}` | call any HTTP(S) API in the trusted environment |

`{{name}}` inserts a param or an earlier result (`{{order.rows.0.status}}`), `{{link:crm.order}}` a link URL. Generators: `{{uuid}}`, `{{now}}`, `{{date:YYYYMMDD-HHmmss}}`, `{{rand:6}}` (digits), `{{hex:8}}`. Add `"as": "name"` to keep a result and `"optional": true` to go on after a failure. Browser steps run in dt's own browser session, separate from the chat's.

**JavaScript, Postman/Bruno style.** When the built-in steps are not enough, write a little JS:

| Where | Sees | What it does |
| --- | --- | --- |
| `{"js": "…"}` step | `vars`, `result` (previous step) | anything; its return value is the step's result |
| step `"before"` | `vars`, `args` (the step's input) | change what the step sends (`args.body.requestId = uuid()`), or return new args |
| step `"capture"` | the result | `{"jobId": "json.id", "sku": "json.items[0].sku"}` copies values into `vars` |
| step `"after"` | `vars`, `result` | check it (`test('201', () => expect(result.status).toBe(201))`), keep values, or return a new result |
| script / collection `"vars"`, `"before"`, `"after"` | `vars`, `result` (last step) | defaults and setup for every step; checks at the end. Collections apply to everything below them, outermost first |

Helpers: `uuid()`, `now()`, `date('YYYYMMDD')`, `rand(6)`, `hex(8)`, `log(…)`, `test(name, fn)`, `expect(x).toBe / toEqual / toMatch / toContain / toBeTruthy / toBeGreaterThan / toHaveProperty` (and `.not`), `assert(ok, msg)`. A failing test fails the run; the run shows every test and log line.

```json
{ "http": "POST {{apiBase}}/imports", "body": { "folder": "/upload/{{folder}}" },
  "before": "args.body.lines = JSON.parse(vars.order).items.length;",
  "capture": { "importId": "json.importId" },
  "after": "test('accepted', () => expect(result.status).toBe(202));\nreturn { importId: result.json.importId };" }
```

The code runs in a separate node process with Node's permission model on: no file system, no child processes, an empty environment (no secrets), 128 MB, and 5 seconds per piece (`scripts.jsTimeoutMs`). One process serves one run. Turn it off with `"scripts": { "js": false }`. The agent can try a snippet with `js_run` before saving it. [demo/scripts/partner/send-order-js.json](demo/scripts/partner/send-order-js.json) is the upload example with the document rewritten in JS.

**Calling them.** `script_run` takes the id, the name, or a close name (`"send order"` finds `partner/send-order`; an ambiguous name lists the candidates). `"tool": true` (or a tool name) on a script makes it a tool of its own, with its params as arguments. A collection can be one tool too (⚙ on `/admin`, or `script_collection`): its description lists the scripts with their params, and it runs one by name. Both appear in Open WebUI and MCP clients like any other tool, and update when the scripts change.

**The example, end to end** ([demo/scripts/partner/send-order.json](demo/scripts/partner/send-order.json)): find an order template in a local folder, read it, make a new folder name and order id, rewrite the document (the order id everywhere it appears, a new uuid per line item, the customer from a param, the timestamp), upload it to that folder on SFTP, and POST the folder to the partner's import API. It is one call afterwards: `partner {"script": "send order", "params": {"customerId": "C-42"}}`.

## File stores

Local folders and SFTP servers, under `files` in `config.json`:

```json
"files": {
  "templates": { "type": "local", "path": "files/templates" },
  "partner":   { "type": "sftp", "host": "sftp.dev.example.com", "user": "dt", "password": "${PARTNER_SFTP_PASSWORD}",
                 "root": "/upload", "write": true },
  "archive":   { "type": "sftp", "host": "files.dev.example.com", "user": "dt-reader", "privateKeyFile": "keys/archive_ed25519",
                 "passphrase": "${ARCHIVE_SFTP_KEY_PASSPHRASE:-}", "hostKey": "SHA256:…", "root": "/exports" }
}
```

Tools: `files_stores`, `files_list` (glob, recursive), `files_search` (by name glob and/or text inside, with the matching line), `files_read`, `files_write`, `files_copy` (between stores). Paths are relative to the store root and cannot leave it. Local paths are relative to the config folder (in Docker, `/dt`). SFTP logs in with a `password`, or a key: `privateKeyFile` (a path in the config folder, e.g. `keys/id_ed25519`) or `privateKey` (the key text; `\n` for line breaks), with an optional `passphrase`. `hostKey` (`SHA256:…`, as `ssh-keygen -lf` prints it) pins the server key. [config.example.json](config.example.json) has both kinds.

**Writes are opt-in.** A store is read-only unless it has `"write": true`, and a write never replaces a file unless `overwrite` is set. Script `http` steps and the API client can call any HTTP(S) destination without per-service configuration. Everything else in dt stays read-only.

## Code mode

To compute something, the agent can write a little JavaScript instead of making many tool calls: the `code` tool runs it with every dt tool at hand, and the chat shows the code and its output.

```js
const r = await tools.pg_query({ env: 'demo', sql: 'select status, total from sales.orders', all: true });
const by = {};
for (const o of r.rows) (by[o.status] ||= []).push(Number(o.total));
for (const [s, xs] of Object.entries(by)) text(s, xs.length, (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2));
```

- `await tools.<any tool>(args)` (or `tools.call(name, args)`; `await tools.list()` lists them); a failing tool throws, so `try`/`catch` works. `text(...)` prints (objects as pretty JSON); a returned value is shown too. The same helpers as in scripts (`uuid`, `date`, `diffLists`, …).
- It runs in the script sandbox (no files, no network, no secrets), for up to 60 s (`scripts.codeTimeoutMs`). Tool calls go back to dt over the sandbox's pipe and run as normal calls: same rate limits, same read-only rules, logged as source `code`.
- The answer has the output for the model and a `code` view for the user (code, output, the tools it called, links to their views).
- Script `js` steps and hooks can call tools the same way.

## Code: index, impact, tests, patches

Every fetched repo gets a **code index** in `cache/code/<PROJECT>/<repo>/`: passports, `repo_fetch`, `code_index` and workspaces build it with no extra network. It has two parts.

- **Trigram index** (`tri.bin`) over every text file (Java, Kotlin, yml, properties, SQL, XML, …).
  - `code_search` greps all indexed repos at once. It takes text or a regex, and a path glob.
  - The literal parts of the pattern (`jdbc\.update\("update s\d` → `jdbc.update("update s`; `(ledger|coupon)Op1` → `ledgerOp1` or `couponOp1`) pick the files that can match. Only those files are read and matched.
  - It works the way Google's codesearch and zoekt do, and it is built in, so the container needs no ripgrep.
- **Symbol graph** (`graph.json`), regex and brace level like the passport:
  - classes, fields, constructors and methods with line ranges, and Spring roles;
  - injected dependencies, and calls typed through fields, parameters and locals (including `new X(...).m()`);
  - interface-to-implementation dispatch;
  - entity fields mapped to columns (`@Table`, `@Column`, snake case), and the SQL inside methods;
  - plus the passport findings (tables, Kafka topics consumed and produced, endpoints, Feign calls, ES indices, database functions), each attached to the method it is in.

**`impact`** answers "what is affected if this changes". It walks "who uses it" back through:

- the graphs of every indexed repo and workspace;
- the Postgres usage index of an env (functions, views, triggers, FKs);
- the passports of services that are not indexed.

The target can be:

- a method or class (`PaymentService#create`, an FQN, `File.java:42`);
- a table (`pay.payments`);
- a column (`pay.payments.fee`): entity fields mapped to it, getters and setters called on them, SQL naming it, function bodies and views that read the table and mention it, and indexes and constraints on it;
- a database function;
- a topic (`topic:payments.created`): producer, then the consumers in every service;
- an ES index;
- an endpoint (`POST /payments/7/settle`): its handler, plus the Feign clients calling it from other services.

The answer comes in layers by distance, with file:line and the reason for each step. It lists the endpoints, topics, tables and services reached, and the tests that exercise the code (run those). Text mentions in config and SQL files come from the trigram index. The user sees it as the `impact` view.

| Question | Tool |
| --- | --- |
| Which repo and folder holds library X? | `find "repo: X"` (after `catalog_sync what=bitbucket`) |
| What happens when this endpoint/listener/job runs, and what leaves the service? | `passport` (flows) |
| Where is this string, key, SQL, log message? | `code_search` |
| Which class/method is it? | `code_symbols` |
| What breaks if I change it? Which tests cover it? | `impact` |
| Schema for a test database | `ddl_snapshot` |

### Libraries and flows

Internal libraries often live in a repo called `commons` or `starter`, and only the folders inside it carry the real names. Sometimes a folder isn't even named like its artifact: `audit/` builds `acme-audit-core`.

**`catalog_sync what=bitbucket`** indexes every Bitbucket repo once. For each repo it reads:

- the root build files and the first-level folders;
- the Maven `<modules>`, with each module's own `artifactId` (its pom, not a dependency's);
- the Gradle `settings.gradle` includes.

It runs at 8 requests/s (`passports.indexRatePerSec`). Repos indexed in the last 7 days are kept, so later runs only ask Bitbucket for the repo list. The result goes to `cache/bitbucket/_index.json` and to the catalog (`find "repo: acme-audit-core"`).

Passports look libraries up in this order:
1. a mapping, which can name a module (`"acme-audit-core": "LIB/commons/audit"`);
2. the index: a module declaring the artifact, then the repo itself, then a folder with the name (or `<repo>-<folder>`);
3. repos found by searching names, but only as candidates. Each is looked at on Bitbucket (its folders, its root and module poms) and taken only if it declares the artifact or is named like it.

Nothing is fetched on a guess. When no repo declares the artifact, the passport says which repos it looked inside.

For the version, one `git ls-remote` lists the repo's tags and branches. dt fetches the first of `v1.2.0`, `1.2.0`, `<artifact>-1.2.0`, `<repo>-1.2.0`, `release/1.2.0` that exists. A version without a tag, such as a SNAPSHOT or an untagged release, is looked for in the build files at the branch tips:
- files: `gradle.properties`, `build.gradle(.kts)`, `pom.xml`, of the module and the root;
- branch order: main/master, `develop`, `release/*`, then the others; default limits are eight branches, 32 requests and ten seconds (configurable);
- the branch that declares exactly that version is fetched (`acme-starter-kafka 2.1.0-SNAPSHOT: no tag; branch develop declares it (pom.xml)`).

Missing versions, lookup timeouts and stale refs fall back to the latest default branch, explicitly marked `exactVersion: false`. Several libraries in one repo share ref listings, build-file reads and fetches. Cold/refresh `passport` calls return an owned job immediately; poll with `service` and `job`. Cached reads remain immediate. See [search and revision behavior](docs/code-search-and-revisions.md).

**Workspaces don't fetch libraries.** The build takes their jars from your repository (Nexus). For flows through library code, a workspace uses the indexes the service's passport built. `libraries=true` fetches the library sources now, for a service without a passport.

A local checkout whose history no longer matches the remote (after a force-push or rebase) is dropped and fetched fresh, with a note in the log.

Each library module a passport or workspace pulls gets its own code index (`cache/code/LIB/commons/audit`). The service's graph and its libraries' graphs join:

- a type a library declares is that class, not an external one;
- an interface of a library reaches the service's implementations.

So a **controller of a starter** that calls a `ProcessHandler` the service implements leads into the service's code, and from there to what leaves the service.

The passport now has **flows**: every entry point (endpoints, also the ones a library serves; Kafka listeners; `@Scheduled` jobs; event listeners). For each one it shows:

- the chain of classes through service and libraries;
- what leaves: topics produced (a library publisher's `${acme.events.topic}` resolved with the service's config), HTTP (Feign, RestTemplate, WebClient), tables read and written (SQL, JDBC, Spring Data repositories), database functions;
- the beans on the chain;
- the dependencies at its edge.

`impact` crosses the same line. Changing `OrderService#place` reaches `POST /process/{type}` served by the library.

**Typed method inputs.** Use `test_inputs` with a retained Joern analysis and a Java or JavaScript method name. It builds argument tuples from types, fields and guard literals. Small finite domains are exhaustive. Larger ones support replayable sampling or ordered pages. [Examples, property checks and measured coverage](docs/typed-inputs.md).

```sh
node cli.js tool which_analyses_exist '{}'
node cli.js tool test_inputs '{"analysis":"ID","method":"score","limit":32}'
```

**Entry-point test suggestions.** Run `test_suggest` on a workspace to list HTTP handlers, Kafka listeners, scheduled jobs and other detected consumers, including pinned starter code. Copy an exact entry into the second call.

```sh
node cli.js tool test_suggest '{"workspace":"ID"}'
node cli.js tool test_suggest '{"workspace":"ID","target":"kafka payments"}'
```

The second call returns `plan` and proposed `files`. It refreshes the source graph and waits for configured Joern analysis. Check warnings for missing libraries, unmatched methods and source-only fallback. The plan includes guard locations, assumptions, builders, mock interactions and candidate output fields. Consecutive supported early returns get a test for each rejection plus a valid input that passes all guards. For example, a payment listener rejecting zero amounts and blocked customers gets three cases. Unresolved predicates and incomplete inputs have TODOs in disabled tests. This is branch planning, not exhaustive path enumeration.

Review the expected outcomes, merge any existing files and use `workspace_write` followed by `test_run` with `coverage:true`. The preview never installs tests. MockMvc and direct listener invocation exercise the service chain. Use isolated replay for actual SQL changes, serialized messages and HTTP requests. Check measured coverage before claiming a branch was exercised.

**Flow tests.** `test_context` with an endpoint (`"POST /process/order"`), a listener, a job, a library class or `flow: true` gives the context for one isolated test of the whole flow:

- the **real beans of the chain** in `@Import`, including the library's;
- `@WebMvcTest(controllers = …)` for endpoints (a library controller also needs the `@Import`), or `@SpringJUnitConfig` for listeners and jobs, which are called as the framework would;
- **everything at the edge mocked**: repositories, clients, `KafkaTemplate`, `RestTemplate`, `JdbcTemplate`, and beans not on the flow;
- the `@Value` properties the chain needs, from the service's config (`@TestPropertySource`);
- what to stub, and what to `verify` on what leaves (`send(eq("orders.placed"), …)`).

The libraries must be resolvable by the build (your Nexus). Their sources come from Bitbucket.

### Tests and patches

The flow is `workspace_open` → (`test_data` once) → `test_context` → `workspace_write` → `test_run` → `workspace_write` (fix) → `test_run` → `workspace_patch`.

**Test data from the service's edges.** `test_data` writes one helper, `TestData.java`, into the module's test sources (next to the application class), with a valid object for every type that enters or leaves the service:
- request bodies and path variables of its controllers;
- payloads of its Kafka listeners (a JSON DTO, or a text the listener parses: `Long.parseLong(id)` gives the id as text) and of what it sends (`KafkaTemplate<K, V>`);
- the entities its repositories read, as a row of the database holds them: through the constructor, then the id and the columns the database fills (`created_at`); a dictionary entity is a real row, and all its rows come as a list (`carriers()`);
- what its Feign clients answer.

Values come from what is known, most binding first:
1. Bean Validation (`@Size`, `@Pattern`, `@Positive`, `@DecimalMax`…);
2. the database column the name maps to: length, scale, CHECK lists and ranges, and an FK to a dictionary table, which gives a real row (the active one when the table has such a flag);
3. how the code parses a string;
4. the name (email, country, zip…);
5. the type.

**Dictionaries** (`d_*` tables, their rows synced with the catalog) are recognized in every form a service uses them in, in its own code and its internal libraries (their indexes come from the passport):
- an enum named like the table (`ServiceLevel` ↔ `d_service_levels`): its value is a code the table has, in the enum's own order. The answer lists codes the table has and the enum lacks (`enumDiffers`);
- an `@Entity` on the table, read by a repository;
- a model class with `code` and `name` named like the table (`ParcelTypeDictionary`), or a general one (`DictionaryModel(id, code, name)` from a library) that a DAO fills from the table with `JdbcTemplate`.

For each form, TestData has an active row, all rows, and the active rows when the table has an `active` flag (`parcelType()`, `parcelTypes()`, `activeParcelTypes()`), built through the class's constructor from the real rows. A field named like a dictionary (`carrierCode`, `parcelType`, `country`) gets a real code. Its validation cases add one that is shaped like a real code but not in the table (`DE` → `ZZ`): validation passes, and the service decides. The answer says which methods read each dictionary (`ShipDictionaries#parcelTypes (jdbc, active only)`), and `test_context` stubs those reads with the matching list: the active rows when the query asks for them.

**Topics.** With `env`, Kafka payloads take values from the topic's schema (Avro or JSON Schema from the registry) and its last messages (`catalog_sync what=kafka`):
- enum symbols, and the values seen most often (`scanType: IN_HUB`, `sku: SKU-778`, a weight as `"0.750"`);
- never the values of personal fields (names, emails, addresses, phones, accounts): those stay synthetic.

A listener that takes a String and reads it into a DTO (`mapper.readValue(payload, ParcelScanned.class)`) gets `parcelsScannedMessage()` = the DTO as JSON. A listener with no DTO gets the last message with its personal values replaced. A DTO that differs from its topic's schema is reported (`differs: { notInDto: ['carrierName'] }`).

In flow skeletons, a DAO that only reads on the flow is mocked at the edge and stubbed from TestData, while a DAO that writes stays real and its SQL is verified on the mocked `JdbcTemplate`. An `ObjectMapper` is never mocked: the test gets Boot's Jackson configuration.

The ids of one concept are one constant (`ORDER_ID`), so a body, an event and a row agree, and a test can follow them through the service. Bodies validated with `@Valid` get `<body>Cases()`: each constraint broken (`false`) and the edges that still pass (`true`), nested where `@Valid` cascades, for `@ParameterizedTest @MethodSource("pkg.TestData#createShipmentCases")`. `TestData.with(x, "field", value)` gives a variant (records through their constructor), and `TestData.json(x)` gives the JSON. With `env`, the values come from that environment's synced database. The class is compile-checked, and you can edit it freely. Once it exists, `test_context` uses it in its skeletons:
- arguments from its factories and id constants;
- stubs written out: a repository read returns `Optional.of(TestData.x())`, or `Optional.empty()` when the method uses the lookup as a guard (`isPresent()`), and `save` returns its argument.

For database tests, `TestData.Rows` has one insert method per table the service uses (and the parent tables they need), as plain SQL over the test's `JdbcTemplate`:
- every required column (not null, no default) gets a value;
- an FK to a dictionary points at a loaded row;
- an FK to another table is a parameter, or that table's row inserted first (`rows.payment()`, or `rows.payment(customerId)` to share one customer);
- CHECK lists give their first value, and unique columns count up.

Change a value in the SQL when the test needs another one, or write the `update` in the test.

`test_context` flow skeletons take their input from TestData too: the request body, the path ids, the listener's payload (also a text it parses). The mocks at the edge get the same stubs as unit skeletons.

TestData is plain Java and yours to change. It carries a `dt-generated:` hash of its content, and dt rewrites it only while it is exactly what dt wrote. Once you edit it, `test_data` leaves the file as it is and returns what it would generate now (`source`), to copy parts from.

On the fixture `test/fixtures/shipping-service` (with the library `test/fixtures/dict-lib` and the topics in `test/fixtures/kafka`), the 52 tests written against `TestData` pass: validation cases, service, listeners, JPA on the snapshot and rows read back. So do the unit and flow skeletons as they come (`test/testdata.live.test.js`).

1. **`workspace_open`** checks out master/main, a branch, a tag, a commit, or what is deployed in an env (`service` + `env`) into `work/<id>`. The checkout is writable and indexed.
2. **`test_context`** collects what the agent needs for an isolated test of a class or method:
   - its source, its Spring role and the style that fits it:
     - plain JUnit for logic;
     - Mockito (`@Mock` each dependency, `@InjectMocks`) for services, components and Kafka listeners (call the listener method directly);
     - `@WebMvcTest` + MockMvc with `@MockBean`, or `@MockitoBean` on Boot 3.4+, for controllers;
     - `@DataJpaTest` / `@JdbcTest` against the real schema for repositories and DAOs;
   - the dependencies with their methods, and what each method calls on them (what to stub);
   - the project's test setup (JUnit 4 or 5, AssertJ, Boot version, Testcontainers), an existing test to copy the style from, and rules;
   - a skeleton that compiles.
   With `env`, it also writes a **DDL snapshot** of the tables the class touches to `src/test/resources/dt-schema/<db>.sql`, and suggests inserts (parents first, only columns that need a value). The snapshot also has every function of those tables' schemas, and the rows of the dictionary tables it includes, so FKs to them hold. Dictionary tables are those named `d_*` (`pg.dictionaries`, a regex), synced with the catalog up to `pg.dictionaryRows` (10000) rows each. The snapshot grows as more tests need more tables.
3. **`test_run`** runs the named tests with the repo's own build (Maven or Gradle; the wrapper when there is one) and answers with:
   - each test with its status and time;
   - failures with their messages;
   - **code parts to work on**: the frames of the stack trace that are in the repo, with the lines around them;
   - compile errors with their lines.
   With `env` + `db` (or `ddl_path`), the run gets a throwaway database on the test Postgres, loaded with the snapshot. Spring gets it as `SPRING_DATASOURCE_*` env vars, which reach the test JVM under both Maven and Gradle; Flyway, Liquibase and `spring.sql.init` are off. Long runs answer "running" with a job id, like `catalog_sync`.
   **Fast by default.** On a Maven project, the first run of a workspace module calls Maven once to compile everything and write the test classpath. After that, ordinary Java modules compile changed sources and their callers with `javac`. Modules with Lombok, annotation processors or generated sources use the project’s `test-compile` / `testClasses` configuration, then retain fast test selection. Changed production/config inputs trigger regeneration; unchanged successful outputs are reused. The selected tests then run in one JVM through a small JUnit Platform launcher of dt's own. A rerun takes about a second, a fix plus run about 5 s, a Spring slice 5–9 s; a full Maven build of the same tests takes 11–14 s (measured on the fixture).
   - `files: [{path, content | edits}]` writes before running, so each try is one call.
   - `mode: "build"` runs the project's own Maven/Gradle: do it once before the patch. Gradle and Kotlin projects always use the build.
   - Every result is kept per test, with a fingerprint of the code under test (not the tests).
   **Coverage of changes.** `workspace_coverage_plan` finds added/modified JVM production lines against the workspace base (or `base`). Run `test_run` with `coverage: true` and optionally `coverage_base`; `workspace_coverage` shows missed lines/branches, retained source excerpts and exact source freshness. No previous project coverage is needed. The native view selects one file, prepares a source read and exports a regression briefing/JSON. Unknown mappings and stale reports cannot claim full coverage. See [setup, limitations and reproducible Lombok regression](docs/workspace-change-coverage.md).
   **Compile checks on every write.** `workspace_write` (and `test_run files=`) compiles a written Java file right away against its module's classpath, and answers `compile` with:
   - `errors`: what does not compile, with the line;
   - `fixed`: what dt already fixed in the file, when there is one clear fix:
     - a missing import when exactly one class is available in the module's sources or classpath; same-name collisions are offered as suggestions, with project and internal packages first (`passports.internalGroups`), then the JDK and common libraries. Suggestions include ranking reasons; preference alone never applies an ambiguous import;
     - static imports of test helpers (`assertThat`, `when`, `verify`, `any`, `eq`, `get`/`post`, `status`, `jsonPath`…) when the provider is unique; competing test libraries are offered as choices;
     - an import from a package that is not there, when the class is somewhere else (`javax.persistence` → `jakarta.persistence`);
     - `@MockBean`/`@SpyBean` ↔ `@MockitoBean`/`@MockitoSpyBean`, whichever this Spring Boot has;
     - `throws Exception` on a test method that calls something throwing a checked exception;
   - `suggestions`: ready `edits` to choose from: which of several classes to import, a method that is not there with the names the class has (`PaymentService has no settel: settle?`), ambiguous `any()`, `throws` outside tests;
   - `alsoBroken`: for a main class, the classes that use it and no longer compile.

   With errors left, `test_run files=` does not run: the errors are the answer. After a run, failures that need a mechanical fix come back as `suggestions` too: an unused Mockito stubbing (`lenient()` or remove it), a stubbing with other arguments than the call, mixed matchers, a `@Value` property the test's context lacks (`@TestPropertySource` with the value from the application properties), a bean the slice lacks (`@MockitoBean`/`@MockBean` field, or `@Import` for the service's own classes).

   The compiler stays warm: a small Java program of dt's own runs the JDK's compiler (`javax.tools`) in one JVM per JDK, on the runner when there is one. It checks only the written files (plus the sources they reference, from the sourcepath), stops before writing classes, for ordinary Java. Lombok/annotation-processed modules use the project compiler to regenerate builders, accessors and other generated APIs; generated-symbol errors never trigger guessed import fixes. An ordinary warm check takes 0.2–0.6 s; the first one of a workspace waits for its classpath:
   - Maven: `compile dependency:build-classpath` with compile errors not failing it, so a broken test file doesn't block it (or the fast run's prepare when there is one);
   - Gradle: a small init script prints the test compile classpath, the annotation processors, the release and the sources of the modules it depends on; nothing is compiled.

   `workspace_open` starts that in the background for the module with the most tests. A write waits up to `tests.compileWaitMs` (45 s) for it, else answers `pending` and the next write is checked. Both are on by default: `tests.compileCheck: false` (or `DT_COMPILE_CHECK=0`) turns the checks off, `tests.compileFix: false` (or `DT_COMPILE_FIX=0`) keeps checking but leaves files as written and offers the fixes as one edit list. Per call, `workspace_write` and `test_run` take `check: false` and `fix: false`. Kotlin files are checked by `test_run` (the build compiles them).
4. **`workspace_push`** (only when you ask) commits the workspace's changes and pushes them to a branch:
   - a new branch starts from the workspace's commit;
   - an existing branch gets the commit on its tip: when it moved since the workspace was opened, the commit is replayed there, and a conflict stops it with nothing pushed and the changes kept.

   The answer has the commit, the files and each test with its proof. Pushing is off unless `"push": { "enabled": true }`. It never goes to the repo's default branch, `main`, `master` or anything under `release/`, whatever the config says; `push.protect` adds patterns (`hotfix/*`). It is never forced. `push.author` (`"Name <email>"`) names the commits. The Bitbucket token needs write access to the repo.
5. **`workspace_patch`** lists each test in the patch with its proof:
   - **red-green**: it failed, the code changed, then it passed, so it catches the bug;
   - **green-only**: never seen failing. That's fine for behaviour that already worked, suspicious for a bug fix;
   - **failing**.

   It also says whether the tests passed in a full build. The patch view shows the same.

   **For small bugs:** write one test that reproduces the bug, see it fail (`test_run`), fix with `test_run files=[{path, edits}]`, see it pass, run `mode: "build"` once, then take the patch. For pure logic (rounding, limits, parsing) the skeleton suggests a `@ParameterizedTest` with boundary values. The context also includes the bodies of the methods the target calls, so less reading is needed first.
6. **`workspace_patch`** returns one git patch against the commit the workspace was opened at: new tests, the snapshot, fixes. The user sees it as a colored diff with **Download .patch** (`/patch/<id>.patch`). Apply it with `git apply --index`. The patch commits nothing; `workspace_push` does, when you ask.

`ddl_snapshot` writes the DDL of a synced database: extensions, schemas, enum and domain types, sequences, tables (defaults, identity, generated columns, constraints, indexes, comments), functions and procedures, views in dependency order, and triggers. It can do all of it, or only some tables or functions, or what a service uses, closed over what they need (FK targets, trigger functions, called functions and the tables they touch). A snapshot of a whole database loads into an empty one and reproduces the same catalog. The stress test checks that on 2,000 tables.

**Where builds run: the runner.** With compose, test builds don't run in dt. The `runner` service (in the `jdk` profile) runs them: Maven, Gradle, javac and the test JVM. It has:
- the JDK and Maven of the `jdk` profile;
- the workspace and build-cache volumes;
- the **host's Docker socket**, so **Testcontainers works**. Its containers start on your Docker (Docker Desktop's image cache included), and tests reach them through `host.docker.internal`.

It has no config folder and no secrets: dt sends each command with the environment that build needs (repository credentials included). It answers only on the compose network and only with `DT_RUNNER_TOKEN`, which `run.sh` writes into `.env` the first time. Other containers there, such as the browser, must not reach a service with Docker access. It runs commands only inside the workspace and build folders, and cancelling a job stops the command on the runner.

The runner's user gets the socket's group through `DT_DOCKER_GID`: `run.sh` sets 0 for Docker Desktop and the socket's group for a Linux engine. `TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX` points Testcontainers at your registry mirror. `doctor` checks the runner, its JDK, Maven and Docker. Without a runner (no compose, or the `jdk` profile off), builds run in dt itself, with a note that Testcontainers has no Docker there.

Giving the runner the host's Docker means test code can start and stop containers on that host, so only run tests of code you'd also build on your own machine.

**Running tests needs a JDK and a scratch Postgres.** With compose, the `jdk` and `testdb` profiles provide them (on by default in `run.sh`):

- `jdk` copies JDK 21 and Maven from the official `maven` image into a volume that dt and the runner mount at `/opt/jdk` (a one-shot, still with no Dockerfile), and starts the runner.
- `testdb` is Postgres on tmpfs, reachable only on the compose network.
- The Maven and Gradle caches live in `cache/m2` and `cache/gradle` of the config folder.

Without Docker, dt uses `JAVA_HOME`/PATH and `~/.m2`. The `tests` section of `config.json` overrides any of it:

```json
"tests": {
  "javaHome": "/usr/lib/jvm/temurin-21",
  "maven": "/opt/maven/bin/mvn",
  "mavenSettings": "maven-settings.xml",
  "pgUrl": "postgres://dt:dt@localhost:55432/postgres",
  "offline": false, "timeoutMs": 900000,
  "compileCheck": true, "compileFix": true, "compileWaitMs": 45000
}
```

- `mavenSettings` is relative to the config folder; use it for your Nexus mirror.
- `pgUrl` is refused when it is one of the environments' databases. That is the only database dt ever writes to, and it only touches `dt_test_*` databases.
- On a JDK newer than the project's Mockito/Byte Buddy (for example, Boot 3.3 on Java 24), runs set `-Dnet.bytebuddy.experimental=true` (`tests.javaToolOptions`).

### Company repositories and build credentials

Real builds read the company repository and its credentials from the machine. `build.gradle` uses `nexusUrl`, `mavenUser` and `mavenPassword` from `~/.gradle/gradle.properties`, and Maven uses `settings.xml`. Without them the build script fails before compiling anything. dt passes them to every test run, never writes them to disk, and masks their values in everything it shows:

- **Gradle:** `gradle.properties` in the config folder (and `tests.gradleProperties` files, and `~/.gradle/gradle.properties` when `GRADLE_USER_HOME` points elsewhere, as in the container). Project properties go to Gradle as `ORG_GRADLE_PROJECT_<name>` env vars, and `systemProp.*`/`org.gradle.*` as `-D`. Values may be `${VAR}` from `.env`:
  ```properties
  nexusUrl=https://nexus.example.com/repository/maven-public
  mavenUser=ci-reader
  mavenPassword=${NEXUS_PASSWORD}
  ```
- **Maven:** `maven-settings.xml` in the config folder (or `tests.mavenSettings`).
- **Env vars for any build:** `"tests": { "env": { "NEXUS_TOKEN": "${NEXUS_TOKEN}" } }`.

When a build fails for a missing property, a 401 or unresolved dependencies, `test_run` says where these settings go. This is tested against a password-protected repository.

## Showcase: everything about one service

```bash
sh demo/showcase.sh                                     # the demo: payments-service, FeeCalculator#fee
dt showcase payments-service FeeCalculator#fee --envs dev,uat [--ref master] [--test-file FooTest.java]
```

In the chat: "show everything for payments-service and test FeeCalculator.fee". It runs these steps and shows them on one page (`/showcase/<id>`), each with its view embedded:

1. For each environment: health of every service, the live dashboard, and this service's instances with the version, commit and branch deployed. A table then says whether the environments run the same build (`dev 1.1.0-SNAPSHOT@c0ffee1 vs uat 1.0.0@ab2ce56`).
2. The passport with its flows, effective typed ports, manual metadata and correction history, with a direct link to edit the exact source in Admin.
3. Retained semantic analyses for the service and environment, with full commit and generation identities. Missing coverage explains how to build it; viewing the showcase never starts a Joern parse.
4. The impact of the code part.
5. A workspace on master (or `--ref`): `test_context`, the test written (the skeleton, or your file), run (fast on Maven), the results view and the patch.

It doubles as an end-to-end check of dt: every step reports ok or why not, and the CLI exits non-zero when one fails. `test/showcase.live.test.js` runs it against the demo mock (two environments, Bitbucket with real git repos) with Maven. A test that finds a bug is a result, not a failed step: the demo's test finds the fee rounding bug (`expected 0.67, got 0.66`).

### How big, how fast

`node test/stress/code-and-db.js [--repos 40 --files 400] [--pg <url> --tables 2000]` builds synthetic Spring services that call each other (Feign → endpoints) and share topics and tables. It checks every grep against a full scan of the same files and times ripgrep. With `--pg`, it creates, syncs, snapshots and restores a big schema.

On a laptop (M-series, Node 22), with 40 services, 18,200 files (101 MB) and a 2,000-table database:

**Building the index**

| | |
| --- | --- |
| Index build | 36 s in all, 0.9 s per service (median), 2.8 MB/s |
| Index size | 70 MB (trigrams 11 MB, graph 56 MB) |

**Grep**

| | |
| --- | --- |
| Rare literal, class name, config key | 12–46 ms (reads 1–75 of the 18,200 files) |
| Topic name, annotation, regex with a literal | 35–140 ms |
| Full scan in Node, for comparison | 1.2–4.4 s |
| ripgrep, for comparison | 0.42–0.51 s |
| Common word (`return`) or regex without a literal | ~1.3 s: about a full scan. The index can't help, which is where ripgrep wins. |

**Impact**

| | |
| --- | --- |
| Per question | 0.4–0.55 s: hot method, table across 16 services, column, topic through 6 services, endpoint with Feign callers in other services |
| Loading all 40 graphs | 1.2 s, ~370 MB heap. Kept until an index changes. |

**Database**

| | |
| --- | --- |
| `catalog_sync` | 5.9 s (2,200 relations, 501 functions) |
| Usage index | 0.1 s |
| `catalog.txt` | 0.4 s |
| `find` | 2–5 ms |
| DDL of the whole database | 0.4 s (7,500 statements, 2.7 MB) |
| Loading it into an empty database | 71 s, with identical catalogs |
| Snapshot of one function closed over its tables | 0.14 s |

## Views: how results are shown

Every result can be shown in the chat (Open WebUI embeds it) or on its own page. Tables use the result viewer; everything else uses **views**:

| View | Shows | DATA |
| --- | --- | --- |
| `code` | JavaScript that ran, its output, the tools it called | from the `code` tool |
| `json` | a collapsible tree, raw text, copy | any JSON |
| `xml` | re-indented, highlighted | the XML text |
| `table` | rows | an array of objects |
| `list-diff` | only in first · in both · only in last, with counts, filter, copy, duplicates | `{ first, last, labels }` |
| `text-diff` | line diff with context | `{ first, last, labels, format: "json" \| "xml" }` |

- `show(view, data, title)` shows any data with any view; `diff(first, last, labels)` compares two lists (or `mode: "text"`, two texts) and shows the result. Both are plain tools, so scripts use them as steps, and a script run carries the last view a step made: in the chat, running the script shows its diff.
- **Custom views** are added on `/admin` (**Views**: copy a built-in, edit the HTML next to a live preview on sample data) or by the agent with `view_save`. A view is HTML plus a script that reads `DATA`, with helpers: `dt.json`, `dt.table`, `dt.prettyXml`, `dt.highlightXml`, `dt.diffLists`, `dt.diffLines`, `dt.copy`. It may load chart libraries from jsDelivr, cdnjs or unpkg. They live in `views/` in the config folder; one with a built-in's name replaces it.
- **Sandboxed.** View pages are served with a CSP sandbox (no same origin) and `connect-src 'none'`: the data is written into the page, and the page cannot call dt or send anything anywhere. So a view written by the agent can only draw.
- `diffLists` and `diffLines` are also helpers in script JavaScript.

**Files.** `files_browse(store, dir)` shows a store as a tree of nested folders; clicking a file previews it (JSON as a tree, XML highlighted, CSV as a table, text, images, a hex head for binaries). `files_show(store, path)` opens one file with its folder, for "show me the file from that panel". Previews only work for the files of that listing.

**The example** ([demo/scripts/reconcile/shipped-vs-settlement.json](demo/scripts/reconcile/shipped-vs-settlement.json)): the ids of shipped orders from Postgres vs the order ids in the partner's monthly settlement CSV on SFTP. One step queries the column (`pg_query` with `all: true`), one reads the file and keeps the first column (an `after` hook), one runs `diff`. In the chat: "compare our shipped orders with the settlement report" → the `reconcile` collection tool → the three columns, embedded, and the model lists what is missing on each side.

## Call history and shortcuts

Every tool call is logged: MCP, OpenAPI (Open WebUI), the HTTP API, the CLI, and calls made by scripts (marked with their script). The newest ~5000 are kept in `cache/_calls.jsonl`. `call_patterns` (and **History** on `/admin`) finds the repeated work in it:

- **Repeats.** The same tool called 3+ times where only some values change. A number or quoted value inside a text becomes a param named after what it is compared to: three `select … where id = 1001/1002/1003` turn into one step with `{{id}}`.
- **Sequences.** The same tools in the same order, 2+ times: `find → pg_usage` becomes a two-step script.

Each pattern comes as a ready script. **Save as script…** opens it in the editor; the agent can save one with `script_save`. Calls already made by scripts are not suggested again.

## API routes

`api_routes` lists each service's HTTP routes from two sides:
- **from code**: the passports' Spring mappings, with the handler and file:line;
- **from the wire**: requests seen in the browser, with ids folded to `<id>`, how often, the status codes and the query keys.

The wire side fills up by itself: every script with browser steps records what the pages called, `routes_discover` opens a site link (after an optional login script) just to record it, and in the chat the model passes `browser_network_requests` output to `routes_learn`. Observed routes are matched to the code endpoint that serves them, even behind a gateway prefix, so `GET /api/orders/<id>` on the back office is attributed to `order-service` `OrderController.getOrder`. Routes are also in `find` (`api:`). They are kept in `cache/routes.json`.

## Admin (`/admin`)

| Tab | What |
| --- | --- |
| **Index** | Every source per env: configured or not, last sync, size, time taken, last error, and a refresh button for each database, ES, Kafka, Consul, the whole env, or just the index |
| **Explore** | Search the catalog; open a table or function to see its columns or arguments, constraints, triggers, body, "used by" and "uses"; attach a note |
| **Passports** | Build one for a service (optionally mapping it to a repo), rebuild one or all |
| **Scripts** | Collections as nested folders, Postman style: create, rename inline, drag to move, duplicate, delete. Each script has a step editor (kind, target with suggestions, args, "save as", optional, reorder), params, a JSON view, and Run with a field per param showing each step's result. Ctrl/⌘+S saves |
| **Workbench** | Browse nested contexts/services/tickets, edit files, select branch workspaces, run tests and saved actions, inspect Consul/API results; discover goals/tools, run/cancel and retain evidence |
| **Field guide** | Searchable workflow chapters, editable tool examples, native samples, live app briefing and persistent operator knowledge |
| **Views** | Built-in and custom views; edit HTML and sample data with a live (sandboxed) preview, copy or override built-ins |
| **History** | Repeated calls and sequences from the call log, each with **Save as script…**; the calls themselves, filtered by words and source |
| **Sites** | Edit `browser.sites` one site at a time: start URL (`${VAR}` allowed), description, login secret names (marked when `.env` has no value), and the links with a live preview of the URL each opens |
| **API routes** | API routes from code and from the browser, filtered as you type |
| **Jobs** | Every refresh with a live log. A refresh that is already running is joined, not started twice |
| **Config** | Edit `config.json` (validated, applied at once, previous version kept as `config.json.bak`). Shows integrations, every tool with its origin, plugin hashes, load errors; reload tools or update plugins |

Secrets (`.env`) are never shown or edited there.

## Tools

| Group | Tools |
| --- | --- |
| catalog | `find`, `catalog_sync` |
| clickhouse | `clickhouse_databases`, `clickhouse_schema`, `clickhouse_query` |
| pg | `pg_table`, `pg_function`, `pg_usage`, `field_trace` (each field of a function or table to the SQL, row mapper, model field and accessor calls that read it, with deprecations and links), `pg_query` |
| es | `es_search`, `es_health` |
| kafka | `kafka_topic`, `kafka_last`, `kafka_lag` |
| consul | `health` (every service, one call), `consul_service`, `overview` (live dashboard) |
| logs | `logs_search`, `logs_trace` |
| bitbucket | `bitbucket_repos`, `bitbucket_files`, `bitbucket_file`, `bitbucket_prs`, `bitbucket_pr`, `bitbucket_my_prs`, `repo_fetch` |
| confluence | `confluence_search`, `confluence_page`, `docs_search`, `docs_page`, `docs_verify`, `feature`, `diagram` |
| passport | `passport`, `passports`, `who_uses` |
| code | `code_index`, `code_search`, `code_symbols`, `code_read`, `impact`, `ddl_snapshot`, `workspace_open`, `workspace_list`, `workspace_read`, `workspace_write`, `workspace_patch`, `workspace_drop`, `test_data`, `test_context`, `test_run` |
| browser | `browser_sites`, `site_url` (plus the Playwright MCP tools when the `browser` profile runs) |
| api | `api_routes`, `routes_learn`, `routes_discover` |
| scripts | `code`, `script_list`, `script_get`, `script_save`, `script_run`, `script_collection`, `js_run`, plus each script or collection exposed as a tool |
| files | `files_stores`, `files_list`, `files_search`, `files_read`, `files_write`, `files_copy`, `files_browse`, `files_show` |
| views | `show`, `diff`, `view_list`, `view_get`, `view_save` |
| history | `call_history`, `call_patterns` |
| custom, plugin | yours: from `tools.custom` and `tools.plugins` |

Results shaped like tables return a preview plus a `view` link to the full result (`/view/<id>`), which Open WebUI embeds in the chat.

## Field guide and persistent self-context

Open **Admin → Field guide** or `/handbook`. The guide includes 26 chapters,
56 prepared examples, a live reference for every enabled tool, all 20 native
result views and 14 index layers. It covers service/requirement exploration,
Joern and exact revisions, contexts, reproduction, scripts, extensions and
operational effectiveness. Four connected boundary cases explain how defects
can cross UI, internal libraries, APIs, SQL, Kafka and search projections.
An optional local sandbox exercise actually fails and passes the same checks.

**Self-context** reads safe local installation metadata without refreshing
infrastructure or parsing database catalogs. **Save persistent self-context**
keeps generated `operating-context.md` and `capabilities.json` in the current
story’s `dev-tool-self` folder; `operator-notes.md` survives refreshes. The
Task memory link reopens that story, folder and note. Different authenticated
users and stories retain their normal isolation.

```bash
node cli.js tool handbook '{"chapter":"indices"}'
node cli.js tool self_context '{"env":"dev","save":true}'
```

Examples prepare editable arguments and run only after an explicit click.
Returned revisions must come from actual reads; illustrative names and sample
renderers are labeled. See the [portable handbook](docs/handbook/README.md),
[complete built-in reference](docs/handbook/tools.md),
[independent novice review and repairs](docs/handbook/novice-review.md),
[task-based tester/developer reviews and open findings](docs/handbook/novice-task-review.md), and
[verification record](docs/benchmarks/handbook-verification.json).

| | |
| --- | --- |
| ![Interactive field guide](docs/screenshots/handbook-start-desktop.png) **Learn by task** · chapters, decisions and editable examples | ![Persistent installation briefing](docs/screenshots/handbook-self-context-desktop.png) **Self-context** · live capabilities and preserved operator notes |
| ![Executable boundary practice](docs/screenshots/handbook-boundary-practice-desktop.png) **Practice a boundary defect** · real local assertions and retained results | ![Exact source identity](docs/screenshots/handbook-exact-revision-desktop.png) **Pin the source** · carry returned revision keys into the next search |

## Screenshots

The bundled demo uses invented service data and real Postgres ([capture instructions](demo/README.md)). The [complete screenshot gallery](docs/screenshots/README.md) covers every native result view, the newer interactive workflows and mobile layouts. Sample renderers are labeled; semantic evidence screenshots use retained results from the real Joern end-to-end tests. [Machine-readable coverage](docs/screenshots/gallery.json).

![Functionality overview](docs/screenshots/functionality-overview.png)

| | |
| --- | --- |
| ![Service showcase](docs/screenshots/showcase.png) **Showcase** · versions, passport, ports, semantic readiness, impact and tests | ![Semantic code](docs/screenshots/semantic-composed.png) **Semantic flow** · local Joern slices and declared boundary mappings |
| ![Semantic paths in Open WebUI](docs/screenshots/chat-semantic.png) **Open WebUI** · retained source paths, guards and gaps | ![Passport ports in Open WebUI](docs/screenshots/chat-ports-expanded.png) **Open WebUI** · expand typed ports and correction history |
| ![Ports editor](docs/screenshots/admin-ports-editor.png) **Passport editing** · editable arguments, metadata and evidence | ![Context memory](docs/screenshots/admin-context.png) **Context** · plans, nearby files and durable results |
| ![Microservice map](docs/screenshots/microservices-map.png) **Map** · evidence-backed service dependencies | ![Runtime](docs/screenshots/admin-runtime.png) **Runtime** · owned executions, jobs, metadata and configuration |
| ![admin: index status](docs/screenshots/admin-index.png) **/admin** · what is indexed, refresh all or one source | ![admin: table usages](docs/screenshots/admin-explore-table.png) **Explore** · a table: columns, constraints, triggers, who uses it |
| ![admin: function](docs/screenshots/admin-explore-function.png) **Explore** · a function: arguments, callers in code and in the db | ![admin: jobs](docs/screenshots/admin-jobs.png) **Jobs** · every refresh with its log |
| ![chat: reconcile](docs/screenshots/chat-reconcile.png) **In the chat** · shipped orders vs the partner's settlement file on SFTP | ![chat: file](docs/screenshots/chat-file.png) **In the chat** · "show me the order file from the inbox" |
| ![chat: code](docs/screenshots/chat-code.png) **Code mode** · "compute the average order total per status" in one call | |
| ![chat: files](docs/screenshots/chat-files.png) **In the chat** · the SFTP as a tree | ![files](docs/screenshots/files.png) **Files** · nested folders, JSON preview |
| ![text diff](docs/screenshots/view-text-diff.png) **text-diff** · the template vs what was sent | ![admin: views](docs/screenshots/admin-views.png) **Views** · edit a view next to its live preview |
| ![chat: overview](docs/screenshots/chat-overview.png) **In the chat** · live environment dashboard | ![chat: logs](docs/screenshots/chat-logs.png) **In the chat** · log search with timeline |
| ![pg usage](docs/screenshots/pg-usage.png) **pg_usage** · who uses `sales.orders` | ![passport](docs/screenshots/passport.png) **Passport** · a service from its code |
| ![logs](docs/screenshots/logs.png) **Logs** · timeline by level, facets, lines | ![trace](docs/screenshots/trace.png) **Trace** · one request across services |
| ![pull request](docs/screenshots/pull-request.png) **Pull request** · files, diff, comments | ![dashboard](docs/screenshots/dashboard.png) **Dashboard** · health, ES, consumer lag |
| ![health](docs/screenshots/health.png) **health** · every Consul service in one call | ![kafka](docs/screenshots/kafka-last.png) **kafka_last** · latest messages |
| ![admin: scripts](docs/screenshots/admin-scripts.png) **Scripts** · collections, the step editor, a run | ![admin: sites](docs/screenshots/admin-sites.png) **Sites** · a site, its login secrets and link map |
| ![admin: files script](docs/screenshots/admin-script-files.png) **The example** · template → new ids → SFTP → import API, one run | ![admin: history](docs/screenshots/admin-history.png) **History** · repeated work, each a ready script |
| ![admin: js script](docs/screenshots/admin-script-js.png) **JavaScript** · a js step, before/capture/after hooks, tests and log | |
| ![admin: api](docs/screenshots/admin-api.png) **API routes** · from code and from the browser | |
| ![dark: explore](docs/screenshots/admin-explore-table-dark.png) Dark mode | ![dark: passport](docs/screenshots/passport-dark.png) Dark mode |

## Safety
- Views run in sandboxed pages without network access (`connect-src 'none'`); their data is in the page.
- Script JavaScript has explicit engine/time/memory and scoped file/tool capabilities; `scripts.js: false` turns it off. Trusted workspace builds and in-process plugins are not an OS sandbox for hostile tenants; see the operator guide.
- Writing is limited to:
  - file stores marked `"write": true` (never overwriting unless asked);
  - explicit HTTP(S) requests from the API client and script steps;
  - workspaces (`work/<id>`, separate checkouts; patches are explicit, and `workspace_push` is available only when configured, with protected-branch checks);
  - the `dt_test_*` databases of the test Postgres (`tests.pgUrl`, refused when it is an environment's database).
- Postgres statements run in read-only transactions with their own `statement_timeout` (`SET LOCAL`, so it also holds behind PgBouncer): 60 s for queries, 2 min for indexing (`timeouts`); the other sources are only read.
- Ports are published on 127.0.0.1 unless you change `DT_BIND`. Use the team security profile and a TLS gateway before shared network exposure; local mode retains the older API-key/trusted-network behavior.
- Result pages load their data by unguessable ids or signed tokens, so embeds in a sandboxed chat iframe work. Everything else needs a trusted client.
- The Bitbucket token is passed only as a per-command git header; it is never written to `.git/config`.

## What dt is doing: logs, call history, doctor

Every tool call and every job is traced, in `docker logs dt` and in `cache/logs/dt.log`:

```
11:28:38 dt job workspace_open payments-service#axqa start {"job":"mvs16xq79de372"} (job)
11:28:38 dt   workspace_open payments-service#axqa note: reusing 5147f01d64 from …/repos/SHOP/payments-service: nothing downloaded
11:28:39 dt job workspace_open payments-service#axqa ok 732ms  git ls-remote 185ms · git init 68ms · git fetch (local) 220ms · git checkout 43ms · code index 39ms
11:28:47 dt   tests PaymentServiceTest in …#dyb5 maven prepare (test-compile + dependency:build-classpath, once per workspace) 8.5s
11:28:51 dt job tests PaymentServiceTest in …#dyb5 ok 12.4s  maven prepare 8.5s · javac main 0ms · javac tests 0ms · run tests 3.5s
```

- **Each call:** a start line with its arguments, every step that takes a second or fails, notes, and the end: ok with the time per step, or `FAILED in <step>: <error>`.
- **Notes** say when dt took a fallback: a broken `.git` replaced, git unable to chmod (git data moved to `DT_GIT_DIR`), a sha not fetchable, Bitbucket not answering (local copy used), a checkout reused.
- `DT_LOG=calls` leaves out the steps, `DT_LOG=quiet` everything.

In the chat:
- `call_history`: what runs now and in which step, then recent calls with their steps and errors (`failed=true` for failures only).
- `dt_log`: the log's events.
- `job_cancel`: stops a running job and kills its builds and git processes. /admin → Jobs has a Cancel button too.

**`doctor`** (`dt doctor --repo PROJECT/slug [--deep]`, or the tool in the chat) checks what fetching and test runs need, each with a fix:

- folders writable (and whether git can chmod there), and free disk;
- git, and Bitbucket: the token, the API, and `git ls-remote` of the repo (`--deep` also fetches it);
- `java` *and* `javac`, Maven, Gradle, and the Gradle wrapper's download;
- the Maven repository and Gradle home, writable;
- the company repository, reached with the credentials from `maven-settings.xml` / `gradle.properties`;
- Maven Central, the proxy, the test database, and jobs running longer than `tests.timeoutMs`.

dt runs it once at start and prints the problems to the log.

**Sizes:**
- the log rotates at `log.maxMb` (50) MB and keeps `log.files` (3) files;
- the call history keeps 5,000 calls and at most `log.maxMb` (50) MB;
- each principal and chat keeps up to 500 unpinned results, newest first, with a combined limit of `results.maxMb` (500 MiB by default). Named views and pinned task results are exempt.
- clean workspaces unused for `tests.workspaceDays` (7) days may be removed; edits, untracked files, local commits, context links, active builds and unknown Git state protect them. Set `tests.workspaceDays: 0` to disable automatic workspace cleanup.

**Removing old results.** In **Admin → Runtime → Result storage**, check the selected principal and chat, choose 1, 7, 30 or 90 days and select **Preview cleanup**. An administrator can confirm the count and size before deleting. Age uses the file's last modification time. Removed links stop working. This leaves pinned results, task memory, workspaces and other chats intact. A changed selection requires a new preview.

The panel shows free space on the filesystem holding `cache/results`. Below 10 GB, dt adds a low-space note to the call trace when saving a result, at most once per minute per process. `dt doctor` checks this filesystem separately from workspaces and reports a failure below 2 GB. A warning alone never triggers deletion.

**Workspaces and builds:**
- `workspace_open` first reuses the matching repo/ref in the authenticated task, preserving edits and prepared builds across reconnects and process restarts. Reuse does not pull, reset or contact Bitbucket. `fresh=true` creates a separate checkout; existing work stays intact. A new checkout can copy an already-fetched commit locally.
- In a fresh Open WebUI chat call `workspace_resume({})` to [recover the current checkout and patch](docs/openwebui-workflows.md#resume-a-change-across-chats). The same user can continue editing the original Git tree. Each chat keeps its own selection. Explicit `X-DT-Story`, story-bound credentials and MCP sessions remain separate. Use a stable story ID to continue an explicit task across reconnects.
- It runs as a job, so a big repo answers "running" instead of hitting the chat client's timeout.
- Builds run with a clean environment: PATH, HOME, locale, proxies and JAVA_HOME, plus `tests.passEnv`, `tests.env` and the repository settings. Build scripts and tests can't read dt's API key or tokens.
- Gradle uses its build cache (`--build-cache`), shared by all workspaces through the Gradle home.
- Measured research prototypes cover [Java 21/Lombok incremental builds](docs/gradle-workspace-performance.md) and [multiple Testcontainers dependencies versus owned warm leases](docs/testcontainers-workspace-performance.md). Both accept explicit toolchain and resource overrides. Use the [test-adapter guide and compact model profile](docs/test-lease-adapters.md) to wire existing tests correctly. These experiments do not change the production runner's build strategy.

## Troubleshooting

**Docker Desktop reports an unexpected WSL error mentioning `getty`, `console=hvc0` and `/etc/securetty`.** The [LinuxKit startup script](https://github.com/linuxkit/linuxkit/blob/master/pkg/getty/usr/bin/rungetty.sh#L47-L53) prints this warning and continues starting the login prompt. The guest’s [root login policy](https://man7.org/linux/man-pages/man5/securetty.5.html) excludes that virtual console. Leave `securetty` alone. The warning alone cannot explain why WSL stopped or establish resource pressure.

1. Match the failure time to [Docker Desktop's VM log](https://docs.docker.com/engine/daemon/logs/) at `%LOCALAPPDATA%\Docker\log\vm\init.log` and the full `wsl-bootstrap` error. Look for `Out of memory`, `Killed process`, `no space left on device`, I/O errors or failed mounts. If startup fails before logging, [gather Docker diagnostics](https://docs.docker.com/desktop/troubleshoot-and-support/troubleshoot/).
2. Check the Windows drive holding Docker data and the dt home folder. In PowerShell, `Get-PSDrive -PSProvider FileSystem` shows host space. `wsl -l -v` lists distributions and `wsl -d <distro> -- df -h /` checks a running distribution's [virtual disk](https://learn.microsoft.com/windows/wsl/disk-space). The guest may report more free space than the host has.
3. If failures coincide with builds or code analysis, watch `docker stats` during that work. [Memory exhaustion](https://docs.docker.com/engine/daemon/troubleshoot/) can stop containers or the daemon. The default Joern scheduler allows 24 GiB of reservations across one parse (12 GiB) and two queries (6 GiB each). Actual usage varies. To isolate it, wait for active jobs to finish, stop an existing worker with `./run.sh stop semantic`, then use `./run.sh --no-semantic up -d` for a comparison.

**Live calls still start a second apart.** Older copies of `config.json` can set `server.ratePerSec` to `1`. Change that value to `4` or set `DT_RATE_PER_SEC=4` in the Compose `.env` and run `./run.sh up -d`. Per-target `server.networkBudgets` overrides still take priority. Faster pacing can increase downstream load. The concurrency and queue limits still apply.

**Docker Desktop on Windows (or macOS): Gradle hangs, `could not write cache value … daemon … registry.bin`, builds slow.** The config folder is a bind mount of a Windows (or macOS) folder. Those mounts (`9p`, `drvfs`, `fakeowner`, SMB) have no reliable file locks or memory-mapped files, and Gradle's daemon registry, its caches and each project's `.gradle` folder need both. In compose these live on Docker volumes, which are real Linux filesystems inside Docker's VM and much faster too:
- workspaces: `DT_WORK_DIR=/var/dt-work`;
- Gradle home and Maven repository: `/var/dt-build`;
- git data: `/var/dt-git`.

`doctor` shows which folder is on which filesystem. A Gradle run that times out or is cancelled also stops its daemon, so it doesn't keep holding locks. Your `gradle.properties` (repository credentials) is in your Windows user folder (`%USERPROFILE%\.gradle\gradle.properties`), which the container doesn't see: copy it into dt's config folder.

**`Picked up JAVA_TOOL_OPTIONS` in Gradle runs.** dt sets the Byte Buddy flag only for Maven, and only on JDK 22+ (`tests.javaToolOptions`); `tests.javaToolOptionsGradle: true` also sets it for Gradle. If dt's own environment has `JAVA_TOOL_OPTIONS`, Gradle runs don't get it.

**`git fetch` from a local copy: `Could not read from remote repository … correct access rights`.** That was dt copying a commit from an earlier checkout whose git data was gone (`/tmp` of an old container). dt now uses a local copy only if it's a repo of its own with the same remote, and fetches from Bitbucket when a copy can't be read.

**Workspaces or test runs fail and you don't know why.** Run `doctor` (with `repo=PROJECT/slug`), then `call_history failed=true` or `dt_log failed=true`: the failed step and its error are there.

**Passports: `git cannot chmod` / `could not set 'core.filemode' to 'false'` / `not a git repository`.** dt checks once per folder whether git can change file modes there. Where it can't, dt keeps git's data in `DT_GIT_DIR` from the start, notes it once in the log, and checks the files out into `repos/` and `work/` as usual. In compose, `DT_GIT_DIR` is the `dt-git` volume (a one-shot `init` service hands it to dt's user), so the git data survives restarts. Elsewhere, set it to a lasting folder; `doctor` warns when it's in `/tmp`. Background: git cannot manage its files in `repos/`. That happens when the config folder is on a drive that does not allow changing file permissions (a Windows drive under WSL such as `/mnt/c/...`, a network share, some Docker/Colima mounts), or when the containers run as another user. `run.sh` runs them as you (`DT_UID`/`DT_GID` from `id -u`/`id -g`; set them in `.env` to override). Where git still cannot chmod, dt keeps the git data in the container (`DT_GIT_DIR`, default `/tmp/dt-git`) and checks the files out into `repos/` as before; a half-made `.git` from an earlier failure is replaced. Fastest of all: put the config folder on the local disk (in WSL, under `~`, not `/mnt/c`).

**`JavaScript heap out of memory`, then Open WebUI says `Cannot connect to host dt:4000`.** dt died on a call that loaded too much. On big installations:
- **Heavy read-only tools run in a worker** with its own heap (`impact`, `pg_usage`, `pg_table`, `pg_function`, `field_trace`, `who_uses`, `code_search`, `code_symbols`, `feature`, `docs_*`, `knowledge_*`, and the index rebuild of `catalog_sync`). If one still runs out, that call fails and says what to narrow, and dt keeps serving. `tools.workerHeapMb` (or `DT_WORKER_HEAP_MB`) sets its heap, 1024 MB by default; `0` runs them in dt's own heap.
- **PostgreSQL catalogs and usage indexes** use small manifests (`<db>.json`, `_usage.json`), tuple header pages (`*.headers`) and lazy detail records (`*.data`), compressed individually when that saves space. A function lookup reads only the selected body; `body=false` skips it. Large legacy JSON files migrate one object at a time on first use, preserving dictionary rows. Copy the manifest and its referenced files together when moving a cache. Each record is capped at 8 MiB; an oversized object gives a recoverable error and leaves the previous catalog intact. Sync uses bounded cursors and checks object size on PostgreSQL before client JSON parsing. Column analysis stops at 256 Ki characters or 20000 tokens and reports a coverage gap.
- **Dictionary rows** (`d_*` tables, for test data and the DDL snapshot) are kept next to each catalog in `<db>.dictionaries.json` and are capped at `pg.dictionaryBytes` (32 MB) per database. Large sidecars use the same paged reader. Metadata scans do not load their rows.
- **Code graphs** are kept in memory up to `DT_GRAPH_CACHE_MB` (256 MB), the least recently used dropped first.
- **`impact` across many repos** (more than 16 indexed and no `repos` given) takes the repos whose code names the target, as a whole word, then those naming their services, up to 24; its answer says how many of how many. Pass `repos` to choose them yourself.
- **The usage index** is rebuilt by the sync jobs; a lookup between syncs answers from the current one and says when it is stale.
- **Arguments over `tools.maxInputBytes`** (2 MB) are refused at once and kept in the call history only as their size.

`node test/stress/memory.js` measures each tool's memory against big synthetic caches (see its header).

**Indexing a big database is cancelled (`canceling statement due to statement timeout`).** Each catalog query may take `timeouts.pgIndexMs` (2 minutes by default); raise it in `config.json` (or `DT_PG_INDEX_TIMEOUT_MS`). In the chat, `catalog_sync` answers "running" with a job id after ~50 s instead of making the client time out; asking again with that id returns the result.

**Kibana (or another link) opened from an embedded view fails: `Failed to read the 'sessionStorage' property … document is sandboxed and lacks the 'allow-same-origin' flag`.** Open WebUI embeds tool results in a sandboxed iframe, and a tab opened from it inherits that sandbox. The link itself is fine. Open it from the chat answer instead (the agent puts Kibana links there) or with **Copy Kibana link** on the logs view. If you want links in embeds to work directly, turn on Open WebUI's *Settings → Interface → iframe Sandbox Allow Same Origin* (as admin, also the default for everyone under *Admin → Settings → Interface*). That is your call: it lets embedded pages use their own origin (dt's, which differs from Open WebUI's), so they can keep storage and open working tabs. dt's custom views stay sandboxed either way (`/show/…` sends its own CSP sandbox).

**`test_run`: `no Maven` / `no Gradle` / `the test database … is not reachable`.** Add `jdk` and `testdb` to `COMPOSE_PROFILES` (run.sh has them by default), or point `tests.maven` / `tests.javaHome` / `tests.pgUrl` at yours. Behind a corporate mirror, put a Maven `settings.xml` in the config folder and set `tests.mavenSettings`. For Gradle wrappers, point `distributionUrl` at your mirror. The first run downloads the project's dependencies (Spring Boot tests: ~100 MB into `cache/m2`), so it may answer "running"; ask again with the job id. `Mockito cannot mock this class` on a JDK newer than the project's Mockito: use the JDK the project builds with (`tests.javaHome`), or keep the default `tests.javaToolOptions`.

**Partial library graphs.** Workspace analysis keeps verified source revisions and reports unresolved coordinates in `warnings` with `libraryGraphComplete: false`. Treat unobserved effects in those libraries as unknown. Fix missing access or version tags and repeat preparation to fill gaps. Up to four dependencies resolve concurrently. Modules using the same Git checkout take turns.

The Bitbucket catalog reads nested Gradle Groovy and Kotlin builds, multiline includes, directory mappings and literal publication or archive names. It checks up to 100 module builds per repository. Name normalization handles case and punctuation. Dynamically computed coordinates may need an explicit mapping.

**A starter or model library is missing.** A partial analysis returns warnings and `libraryRequests`. Start with the suggested `library_search`. Find candidates with `bitbucket_repos` or use a repository supplied by the user. `library_search` and `library_bind` accept `repo=PROJECT/repo[/module]` for nested Gradle and Maven builds. Inspect Git submodule hints in the owning repository. If no candidate fits, ask for the publishing repository and relative build folder. For a workspace, use `library_bind` and retry the analysis. Only a verified pin enters the workspace graph. A repository search refreshes the shared discovery index. A workspace pin does not edit global configuration.

```sh
node cli.js tool library_search '{"workspace":"ID","artifact":"acme-orders-model"}'
node cli.js tool library_search '{"workspace":"ID","artifact":"acme-orders-model","repo":"LIB/contracts"}'
node cli.js tool library_bind '{"workspace":"ID","artifact":"acme-orders-model","repo":"LIB/contracts","module":"orders/api/model"}'
```

Each required passport source step (repository lookup, deployed commit lookup, Git checkout) has a separate deadline of 180000 ms by default, configurable via `passports.sourceTimeoutMs`. Library preparation reports progress during discovery, version checks, fetching and indexing. `passports.libraryResolutionTimeoutMs` defaults to 60000 per library and `passports.libraryGraphTimeoutMs` to 120000 for the dependency graph. These deadlines cover network waits. `passports.libraryFetchTimeoutMs` controls individual Git fetches. Use `catalog_sync` with `what=bitbucket` for a separate, full repository refresh.

**Persistent mappings.** A full Bitbucket refresh indexes every repo's folders and modules, so a library in `commons/audit` is found by its artifactId. Without the index, dt looks for the library's repo by its artifactId, shorter forms of it (`acme-starter-kafka` → `acme-starter`, for a module of a bigger repo), the name without suffixes like `-starter`/`-core`, and the end of its groupId; in the repo it reads only the module that declares the artifact. When the repo is named otherwise, map it: `"passports": { "libraryRepos": { "acme-starter-*": "LIB/platform-starters" } }` (artifactId or `groupId:artifactId` globs). Gradle versions may come from `gradle.properties`, `ext { }` / `ext.x`, `def`/`val`, `extra[...]`, and maps like `$versions.kafka`.

## Development
```bash
npm test                                                     # node:test, no network
docker run -d --name dt-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16-alpine
DT_TEST_PG_URL=postgres://postgres:pw@127.0.0.1:55432/postgres npm test   # also against a real Postgres
sh demo/start.sh                                             # the demo on http://127.0.0.1:4800/admin (DEMO_BROWSER=1: with a browser); includes an SFTP server
npm run build                                                # rebuild dist/ after changing the sources
```

**Layout:**
- `lib/` holds the sources (`pg`, `es`, `kafka`, `consul`, `logs`, `atlassian`, `git`).
- The index lives in `lib/` too: `catalog`, `pgindex`, `indexer`, `jobs`, `notes`.
- Also in `lib/`: `passport/`, `config` and `migrate`, `tools` (the registry, custom tools and plugins), `browser` and `browser-mcp` (dt's Playwright client), `scripts`, `routes`, `admin` and `webui`.
- `build.js` bundles everything into `dist/` (esbuild), which compose runs. Dependencies: `postgres` and `ssh2` (its optional native add-ons are left out; it runs on plain JS).
- Also: `files` (stores), `calls` (call log and patterns).
- `server.js` and `web/` are the HTTP side, and `cli.js` is the CLI.

Notes for coding agents are in [AGENTS.md](AGENTS.md).

The [state-machine inventory](docs/state-machines.md) maps runtime lifecycles,
artifact publication, editor protocols and parser state, with source references,
guards, recovery paths and suggested transition tests.
The [executable state contracts](docs/state-machine-runtime.md) map those families
to shared transition charts, compact parser states and UTF-8 runner boundaries.
Run `node dev/state-machines.js --check` to verify the chart catalog.

[Tracing and test evidence](docs/observability.md) explains per-chat OpenTelemetry,
local trace inspection, OTLP export and the interactive source/lifecycle coverage
report (`npm run test:coverage`). Both views are available in Admin Runtime and
as Open WebUI tool results.

[Person-service mutation practice](docs/person-mutation-practice.md) provides a
real PostgreSQL → Spring HTTP fixture, 23 query/selection/mapping faults, local
model repair runs, independent holdout checks and reproducible before/after views.

## License
MIT

### Shared project knowledge and outside-in testing

**Admin → Context → Project knowledge** keeps versioned project understanding,
service entry-to-exit maps, assumptions, screenshots, scripts, queries and files
across users and chats. Admins publish; everyone reads. Import an existing
`architecture_service` dossier, preserve exact source pins and reopen its retained
interactive graph without rerunning analysis. `project_context_find/get/save`
and `knowledge_search` expose it to the model. Task progress stays private.

`test_context` now prefers evidenced public callers of a service class and returns
an explicit integration plan. Real service/library code stays on the chain;
database or producer mocks carry no SQL/delivery proof. Intentional class tests
remain available with `flow=false` or `strategy=unit`.
[Setup, version history, examples and scope limits](docs/project-context.md).

### Context: durable task memory and admin scratchpad

Open **Admin → Context & scratchpad** to keep notes, plans, progress, findings,
files, scripts and tool evidence across chats. Contexts are ordinary folders in
`DT_HOME/contexts/<id>/` in the single-user default scope (private stories use a scoped subfolder); they do not need Git and survive workspace cleanup.
Each folder has a managed `index.json` (title, summary, status, tickets,
repositories, workspaces, chat/task IDs, tags and file descriptions), plus an
editable `progress.md`. The runtime directory is gitignored. Back it up separately
from the disposable cache; there is no automatic expiration or remote sharing.

```sh
node cli.js tool context_find '{"query":"SHOP-142"}'
node cli.js tool context_open '{"title":"Investigate order rounding","tickets":["SHOP-142"],"repositories":["SHOP/orders"],"chats":["chat-42"]}'
# Use the returned id in subsequent calls:
node cli.js tool context_write '{"id":"<id>","path":"findings/rounding.md","content":"Evidence: orders.java:42 ...","summary":"Rounding rules and evidence"}'
node cli.js tool context_run '{"id":"<id>","tool":"find","arguments":{"q":"order_total"},"summary":"Locate the function for SHOP-142"}'
```

`context_open` reuses an exact ticket/task match, or a chat match when no ticket
or task is given, and adds discovery links. An explicit id selects that folder;
a new ticket/task in the same chat can have its own context;
if several folders match, it returns candidates without creating or merging one.
Clients supplying `X-OpenWebUI-Chat-Id` or `X-Chat-Id` automatically link the
chat when opening a context (HTTP/OpenAPI/MCP); other clients can supply IDs explicitly.
Repository/workspace links identify related work and can point to several folders.
`context_find` searches metadata, indexed file names and summaries, returning match
reasons; `context_get` lists the folder and files, and `context_read` retrieves the
selected evidence. `context_update` changes metadata (supplied link lists replace
existing lists). `context_write` supports text, append and base64 files;
`context_delete_file` removes a selected note; `files.remove(path)` does the same
inside `code(context=id)`. Use `workspace_delete` for workspace files and
`files_delete` for writable context/local/SFTP stores, passing the revision from
the last read/write. Tracked deletions appear in `workspace_patch`.
Ticket/task/chat identifiers also find candidates indexed under another identity
category; select the returned folder id explicitly to attach links without merging
unrelated work. Read/write revisions allow editors
to reject stale updates. A null `expected_revision` on a write requires a new file.
File bodies remain exactly as supplied: keep credentials and cookies out of notes.
Files are limited to 2 MiB each, 1,000 files / 64 MiB per folder. The normal tool
request budget also applies (2 MiB by default, including JSON/base64 overhead);
the admin uploader accepts files up to 1 MiB. Scripts saved here are files; promote
one with `script_save` and run with `script_run` when execution is wanted.

**A working folder for the model.** `context_list` lists a directory (optional
recursion and pagination); `context_search` finds literal text in file bodies
with bounded line excerpts, file revisions and explicit scan limits. Search scans
at most 16 MiB per call and skips binary files. `context_read` accepts `from`/`to`
for line ranges while returning the revision of the entire file. `context_edit`
applies exact `{find, replace}` edits together: every match must be unique and the
last read's `expected_revision` is required. Failed edits leave the file intact.

Pass the Context id to `code` for an async `files` helper rooted in that folder:

```json
{"context":"<id>","code":"const rows = await files.readJson('inputs/orders.json'); const totals = {}; for (const r of rows) totals[r.status] = (totals[r.status] || 0) + r.amount; await files.writeJson('results/totals.json', totals, {summary:'Order totals by status'}); return totals;"}
```

`files.list(dir, options)`, `files.search(query, options)`, `files.read(path)` and
`files.readFile(path, options)` inspect nearby files; `readFile` returns content,
revision and range metadata. `files.readJson`, `files.write`, `files.writeJson`
and `files.edit(path, edits)` support processing and incremental changes without
sending full files back to chat. Writes create new files by default; fully read
an existing file first to update it with its cached revision. A partial read does
not authorize a whole-file overwrite. The helper resets between code calls;
`files.edit` reads the file first if needed. Tool permissions still apply and
there is no direct host filesystem access or automatic script execution.

`context_get` returns `store: "context:<id>"`. Use that store with existing
`files_list/read/write/search/browse/show/copy` tools, including previews in chat.
No mount configuration is needed. Copies between Context folders or configured
local/SFTP stores preserve binary bytes; destination stores must allow writes,
and existing files require `overwrite: true`. Context limits, managed-index and
symlink protections apply through this adapter too. To export a generated text
file to a linked workspace, use `code` with its context and
`await tools.workspace_write({workspace:'<workspace>', path:'scripts/check.js', content:await files.read('scripts/check.js')})`;
the normal workspace validation, compiler checks and patch review apply. Link
workspaces with `context_update`; that metadata never grants access to arbitrary
host paths. Existing Context files are available immediately, including files
added externally to the folder.

The admin scratchpad lists enabled tools and their exact schemas, accepts editable
JSON arguments, runs through the normal tool validation/permissions, and saves a
redacted snapshot of arguments, timestamps and result or error under `calls/`.
Inspect both `ok` and `saved`: saving can fail after a tool has run. Do not retry a
state-changing call just to save its evidence. Large results have a bounded
scratchpad preview; captures exceeding the file budget return `saveError`.

**Suggest tools** discovers tools without a model. Opting into **Ask configured
model** sends a bounded, redacted goal, summary, discovery links and progress excerpt
to `llm.baseUrl` / `llm.model` (or `LLM_BASE_URL` / `LLM_MODEL`, with optional
`LLM_API_KEY`). It proposes arguments and reports schema errors or missing facts;
it never executes the suggestion. Review and edit before **Run & save result**.
No model configuration is needed for the rest of Context. Tool availability and
permissions are the same as for CLI/MCP calls.

The bundled agent prompt encourages context lookup before multi-step work, reuse
of related evidence, and regular plan/progress/evidence checkpoints. Reapply your
Open WebUI setup to update an existing model's prompt. Context files and model
suggestions are untrusted evidence; verify old findings against current sources.
The direct/tester profiles expose everyday context tools; other operations and
compact profiles reach them through `tool_search` with `query="context"`.

To evaluate Context with a real Qwen served by Ollama, forward the server over SSH
and run the opt-in evaluator against that loopback port:

```sh
ssh -N -L 41435:127.0.0.1:11435 user@model-host
node dev/eval-context-model.js --model MODEL_TAG --output cache/context-evaluation.json
# Include a pre-existing-memory test; enable reasoning when supported:
node dev/eval-context-model.js --model MODEL_TAG --thinking true --cases ledger,reserve,capacity,related --output cache/context-evaluation-thinking.json
```

The evaluator uses the shipped prompt and real enabled tools in an isolated
synthetic home, with a 32K context window, temperature zero and explicit turn/call/
time budgets. Questions do not name Context tools. It checks ledger joins,
revision deduplication and currency rounding, a fresh-chat continuation after
exports disappear, regional failover capacity, and (optionally) reuse of a seeded
completed task. New calculation answers remain outside model-visible stores;
seeded prior results are marked separately from model-created checkpoints.
Reports retain transcripts, source/memory call counts, hashes, model metadata,
independent numeric differences and the temporary home for inspection. This is a
small behavioral evaluation, not certification of general model reliability.

For service-scoped code search, retained commit indexes, library impact and optional graph/Zoekt integration, see [Code search and revisions](docs/code-search-and-revisions.md).

### Microservice map

`map` projects cached passports, catalog inventory and explored UI API routes into
an estate of backend services, UI deployments, UI source repositories and resources.
The overview is an inventory of containers grouped by service-name prefix. Expand
a container to see exact services and evidenced connections; naming groups never
invent dependency arrows. Search reaches entities outside the bounded slice.

A configured site always has its own `ui:<site>` identity, separate from a
same-named backend service. Set `browser.sites.<site>.repository: "PROJECT/ui-repo"`
for a known source binding. Set `browser.sites.<site>.env: "dev"` to bind a
site to that environment; unbound global route observations remain candidates.
Alternatively, save environment-specific mappings with
`map_adjust`. UI nodes never inherit backend Kafka/database connections.
Libraries and unresolved candidates are hidden by default; use the viewer toggles
or `include_libraries` / `include_candidates` to inspect them. Every view states
how many entities remain outside it; download preserves the full binary graph.

```sh
node cli.js tool map '{"env":"dev"}'
node cli.js tool map_search '{"env":"dev","query":"orders"}'
node cli.js tool map_neighbors '{"env":"dev","id":"svc:orders"}'
node cli.js tool map_node '{"env":"dev","id":"pg:orders:sales.orders"}'
node cli.js tool map_path '{"env":"dev","from":"svc:orders","to":"svc:shipping"}'
```

For a focused small-model session, use the `map` tool profile (`tools.profile: "map"`
or `/openapi/map.json`); it exposes the graph workflow, common inspection tools and
discovery without the entire registry. Tool profiles change discovery, not permissions.

Tool exploration returns bounded TSV and small node/action envelopes, rather
than dumping the graph into a model's conversation. `map_node` names the exact
`target.database`, `target.schema`, `target.table`, service or topic and proposes
enabled, schema-checked tools (`pg_query`, Kafka inspection, passports, ELK, ES,
or UI capture). Inspect suggestions before executing. Kafka arrows follow data:
producer → topic → consumer. Database arrows follow dependencies: service → table.
Default paths exclude hierarchy/aggregate strokes; enable `include_hierarchy`
when exploring containers themselves. Static, observed, candidate, suggested
log targets and user annotations retain separate certainty labels.
Ambiguous API owners and database matches remain candidates, never guessed facts.

`map_save` keeps requested feature descriptions and user-flow subgraphs as durable
layers over exact node ids. Supply participants plus optional directed relations
and evidence. `map_layers` returns revisions; overwriting a layer requires its
`expected_revision`. Layers survive passport/catalog refreshes and live in
`DT_HOME/maps/overlays/<env>/` (gitignored, back up separately). They are user
annotations, not proof that a flow executed. A missing participant after refresh
is reported as a gap instead of being recreated as a live service.

The graph cache and overlays use **DTMAP1 binary**, with an interned UTF-8 string
table and fixed uint32 columns. The browser receives `application/vnd.dt.map`;
there is no serialized JSON graph, JSON graph export or giant JSON parse. Indexed
CSR adjacency supports bounded exploration. PostgreSQL inventory is streamed from
`catalog.txt` without reading large catalog bodies. The read-only viewer uses the
vendored **ecs-canvas-graph Canvas SDK**, with its license and source revision in
`web/vendor/ecs-canvas/README.md`. Ordinary JSON remains only for small tool
arguments/results and existing input passport/config contracts.

In **Admin → Context & scratchpad → Explore microservice map**, select a node,
choose an inspection tool, edit its JSON arguments and press **Run tool**. Native
passport, query, log and screenshot visualizations appear inside the inspector;
other results use table or collapsible JSON views. Selection only reads cached
map metadata. Public/Open WebUI embeds remain read-only; execution uses the
verified, authenticated Admin parent. The scratchpad preparation option remains.
**Capture UI screenshot** uses Playwright MCP and closes its isolated session;
browser availability and cleanup failures are explicit.

**Adjust identities or connections** prepares a `map_adjust` request. Supply a
user statement or source/property/request citation. Bind `ui:<site>` deployments
to `uirepo:PROJECT/repo` sources and add evidenced API edges, or suppress a wrong
edge with `suppress:true`. `map_adjustments` lists corrections and revisions;
pass `id` to read one fully, then `expected_revision` to update it. Corrections
live separately in `DT_HOME/maps/adjustments/<env>/*.dtm`, survive refreshes and
are gitignored; back them up separately. Models are instructed to ask for unknown
UI repository/environment/API ownership rather than infer it from names. Manual
edges retain their own certainty and evidence; they are not static code proof.

Verification helpers (synthetic data only):

```sh
node dev/map-fixture.js ./work/map-demo 120 12 # actual passport extraction from 1,800 Java classes
DT_HOME=./work/map-demo DT_PUBLIC_URL=http://127.0.0.1:4497 node cli.js serve --port 4497
# In another terminal, with Playwright installed separately (or on NODE_PATH):
node dev/map-browser-fixture.js 4498
# With both servers running:
node dev/check-map-browser.js http://127.0.0.1:4497 ./work/map-evidence
# Real small-model experiment via an explicitly opened SSH tunnel:
DT_HOME=./work/map-demo node dev/eval-map-model.js --endpoint http://127.0.0.1:41435 --model qwen3.5:4b --output ./work/map-eval.json
```

For recorded usage limits, scratch PostgreSQL workflows, patch versus push, file archival and the Admin map URL behavior, see [Tooling workflows](docs/tooling-workflows.md).

### Radial tool map and feature drafts

Open **Admin → Tool map** or [/workbench?radial=1](http://127.0.0.1:4000/workbench?radial=1). Choose an intent, a source, or any enabled tool. Press **/** to search, **1–4** to pick a sector, **← / →** to page, **Esc** to go back, or click a breadcrumb. Use **M** for JSON, **H** for hints, and **Ctrl/⌘ Enter** to run. Asking the configured model sends the goal, arguments and selected result preview through Workbench help. Review suggestions before running. The generated call uses the selected tool directly. Edit JavaScript switches execution to the existing code sandbox.

After running **bitbucket_repos**, choose **code_search** and press **R**. Select the combined project/repo value and bind it to repo. Browse glob one folder at a time. Bind a search hit’s file and line to **code_read**, then inspect callers with a retained Joern analysis. For data investigations, reuse an event ID from **kafka_last** in **pg_query** params and write a query with $1. Bind a row value to a named **clickhouse_query** placeholder such as {customer:UInt64}. Reuse the resulting trace ID in **es_search**. Each binding copies a typed snapshot from the chosen run. Earlier calls never replay. Editing JSON detaches references. Run history is local to the page.

Use **F** for the feature editor. Add entities with **E**, links with **L**, steps between effects with **W**, and save with **Ctrl/⌘ S**. Capture selected results with **+ Entity** or **+ Code step**. Reorder steps, record assumptions and sources, and use the TLA path preview to prepare an effects diagram. Save drafts before leaving. Revisions live under DT_HOME/features/ in the current principal and story. Single-user default sessions share the local default story. Snapshot links follow ordinary result retention and access rules. Share links only with intended readers.

Chat can discover these tools in the **feature-model** profile or through tool_search. **workbench_map** returns an editor URL for an optional tool and partial arguments. Pass field to get input choices. **feature_view** accepts an unsaved model or a saved ID and optional revision. For example, send this input to **feature_save** and then call **feature_view** with {"id":"checkout"}.

~~~json
{
  "id": "checkout",
  "expected_revision": null,
  "model": {
    "title": "Order placement",
    "entities": [
      {"id":"order","name":"Order","kind":"Entity","fields":"id"},
      {"id":"created","name":"Order created","kind":"Event","fields":"order_id"}
    ],
    "relations": [{
      "sourceId":"order","targetId":"created","label":"emits","card":"1 → 1",
      "from":"id","to":"order_id","source":"Design hypothesis",
      "start":"postgres: insert order","end":"kafka: order_created",
      "steps":[{"name":"Map order","guard":"Only on insert","kind":"Proposed"}]
    }]
  }
}
~~~

Use **feature_list** and **feature_get** to reopen a draft. Send the full model with the latest revision to save edits. Old revisions remain readable. For global publication, an admin can prepare a new architecture document using **feature_prepare**. Check citations and sensitive fields before explicitly running **architecture_save**. The prepared document includes step locations and conditions, omits source excerpts and defaults to creating a new document.

### Architecture observatory

Explore a large service estate, C4 context/container/component views, named feature and data flows, and dev/UAT deployment slices on the vendored interactive canvas. Shared explanations are searchable; admins publish immutable revisions and everyone can read. Replica health and resource measurements keep their source, timestamp and gaps. Export SVG, PNG, JSON, Mermaid or PlantUML. See [setup, permissions and evidence](docs/architecture-observability.md).

```sh
node demo/architecture.js 4046  # synthetic 600-service demo, no Docker required
```

![600-service architecture estate](docs/screenshots/architecture-estate.png)

![Cross-service refund data flow](docs/screenshots/architecture-dataflow.png)

Generate a dossier for one service with `architecture_service`: C4 connections, per-entry boundary paths, requirement citations, Joern evidence and deployment snapshots. Missing exact-revision Joern analyses are built automatically and reused. [Service dossier guide](docs/service-architecture.md). Try `node demo/service-architecture.js 4050` for a source-backed fixture demonstration.


### Investigation workspace

Admin groups investigation, task work and operations in a persistent navigation rail. **Task memory** separates files/progress, a tool scratchpad with structured arguments and native previews, and saved run evidence. **Services map** has its own workspace; **Joern & ports** offers symbol-first queries and a graph editor for boundary corrections. Read-only inline results link to authenticated editing workspaces.

Use **Open request** on an API route, HTTP port or exchange to enter the interactive API explorer. Optional URL-scoped bearer references resolve `.env` values on the server; see [API authentication](docs/browser-api-workbench.md#routes-parameters-and-optional-authentication). The [UI review](docs/ui-ux-review.md) records every Admin area and inline renderer, the prioritized changes and validation evidence.

| | |
| --- | --- |
| ![Editable passport boundary graph](docs/screenshots/ux-passport-graph.png) **Correct ports in the graph** | ![Task memory and tool scratchpad](docs/screenshots/ux-context-scratchpad.png) **Keep investigation evidence together** |

Run `node demo/ui-ux.js` for a disposable local demonstration. [Current screenshots](docs/screenshots/README.md#current-investigation-workspace) and [capture instructions](demo/README.md#investigation-ui-playground) include fixture limitations.

Grafana integration: use a configured existing instance or the optional `grafana` Compose profile. GCX-backed tools manage dashboards and datasources, query frames, and generate a native-widget service-health/API-explorer example; dt can serve authenticated JSON datasets. See [Grafana and code mode](docs/grafana.md) for setup, CRUD examples and the disposable live demo.

Interactive [Postgres notebooks](docs/postgres-notebooks.md) provide editable SQL cells, bound parameters and runnable examples; publish them as native Grafana dashboards with short `/n/<name>` links.

[Investigation notebooks](docs/investigation-notebooks.md) turn recent UI/API/Elasticsearch/Postgres exploration into replayable bug reports: `save_investigation`, `read_investigation`, `reproduce_issue`, and frozen Grafana publication.
