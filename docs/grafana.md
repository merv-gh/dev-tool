# Grafana dashboards, GCX and code mode

Grafana renders and stores dashboards; dt supplies tools and, optionally, JSON datasets. The integration uses the vendor **GCX v1.9.1** binary without a shell. Grafana **13.3.0** and Infinity **3.7.3** are pinned in Compose. Existing instances can be selected entirely through config; no Grafana container is required for them.

## Bundled instance

The existing `observability` Grafana service now also belongs to the `grafana` profile. It retains dashboards/plugins in `grafana-data`; provisioned operational dashboards remain managed files. New tool-created dashboards are editable resources and support CRUD.

Set these in your home folder's `.env` (choose your own strong password):

```dotenv
DT_GRAFANA_URL=http://grafana:3000
DT_GRAFANA_PUBLIC_URL=http://127.0.0.1:3300
DT_GRAFANA_PASSWORD=your-strong-password
DT_GRAFANA_EMBED=true
DT_GRAFANA_DATASOURCE_TOKEN=your-scoped-dt-read-token
```

```sh
docker compose --profile grafana up -d --build dt gcx grafana
```

The GCX init service copies the pinned vendor CLI into a read-only binary volume mounted by dt. It never receives credentials. A nonempty Grafana password enables initial admin creation; without it, the existing anonymous **Viewer** setup remains read-only. Grafana only applies initial-admin credentials when creating a fresh database; changing the environment does not reset an existing password. Anonymous access is local Viewer access, never Editor/Admin. Adjust your existing Grafana authentication settings when publishing it to other users.

For an existing instance, start only `gcx` and `dt`, omitting the `grafana` service. Use `/openapi/grafana.json` or `/mcp?profile=grafana` for the focused tools plus code/discovery. Profiles select discovery, not permissions.

## Existing instance from config

```json
{
  "grafana": {
    "url": "https://grafana.internal.example",
    "publicUrl": "https://grafana.example.com",
    "token": "${GRAFANA_SERVICE_ACCOUNT_TOKEN}",
    "gcx": "/usr/local/bin/gcx",
    "embed": false
  }
}
```

`url` is server-to-server; `publicUrl` is browser-facing and may include a deployment subpath. Service-account tokens are preferred. Self-hosted instances also support `user`/`password` references. The runtime variables `DT_GRAFANA_URL`, `DT_GRAFANA_PUBLIC_URL`, `DT_GRAFANA_TOKEN`, `DT_GRAFANA_USER`, `DT_GRAFANA_PASSWORD`, `DT_GRAFANA_EMBED` and `DT_GCX` override config values. Compose mounts its CLI at `/opt/gcx/gcx` by default.

GCX runs in a fresh private directory with an explicit mode-0600 config, no ambient Grafana credentials/config and bounded output/time. Bodies go through stdin, not command-line arguments. Credential files are removed after each call; errors redact configured secrets. There is no general shell/CLI-flags tool. The typed tools use GCX's authenticated API command.

## Postgres notebooks

[Interactive Postgres notebooks](postgres-notebooks.md) add editable SQL cells, bound inputs, runnable examples and native Grafana publication. Short `/n/<name>` links open the published dashboard with optional input parameters.

## Tools and code mode

| Tool | Operations / output |
| --- | --- |
| `pg_notebook` | Example/list/get/save/run/publish SQL notebooks; revisioned definitions and short Grafana links |
| `grafana_status` | Check Grafana connectivity/version through GCX |
| `grafana_dashboards` | Search title; compact rows, browser URLs, full retained page and continuation at the 1,000-result boundary |
| `grafana_dashboard` | `get`, `save`, `delete`; version, panel summary, browser URL and exact raw read |
| `grafana_datasources` | `list`, `save`, `delete`; `update:true` updates a datasource uid |
| `grafana_query` | Grafana `/api/ds/query`; compact frame schemas/counts or all frames |
| `grafana_example` | Generate native-widget example JSON; `save:true` explicitly creates it |

`all:true` includes the full selected response/page; ordinary model-context limits still apply and keep a raw-data bridge. Compact dashboard/query results say `output.status:"part"`. `sourceView` and `read:{tool:"result_read",arguments:{id,all:true}}` retain exact original JSON without another Grafana request. Never confuse a search page with all dashboards.

```js
const matches = await tools.grafana_dashboards({q:"Services"});
const r = await tools.grafana_dashboard({uid:matches.rows[0].uid,all:true});
r.dashboard.title = "Services — current environment";
return await tools.grafana_dashboard({action:"save",dashboard:r.dashboard});
```

Save preserves the dashboard's `uid` and `version` and sets `overwrite:false`; Grafana rejects stale updates. New dashboards omit `id` and use a new uid/version 0. Delete requires `expectedVersion` from a fresh get. Its preliminary version check detects an already-stale selection; the legacy delete API does not provide an atomic version precondition. Shared writes require dt admin and the corresponding Grafana role. Queries use the configured Grafana identity and its datasource permissions.

```js
const example = await tools.grafana_example({env:"dev"}); // preview only
return await tools.grafana_example({env:"dev",save:true});
```

To delete a dashboard you explicitly selected:

```js
const current = await tools.grafana_dashboard({uid:"my-dashboard"});
return await tools.grafana_dashboard({action:"delete",uid:current.uid,expectedVersion:current.version});
```

## Reuse Grafana widgets with dt as a datasource

The bundled Infinity datasource has uid `dev-tool-json`. Credentials are configured in its server-side `secureJsonData`; panels and browser URLs contain no tokens. `DT_GRAFANA_DT_URL` defaults to `http://dt:4000`; use an address reachable from the Grafana backend for an external instance. Its allowed-host setting restricts where credentials are sent.

Create a dedicated dt read token bound to an environment/story and only the tools the dashboard needs, for example:

```json
{"id":"grafana-read","token":"${GRAFANA_DT_READ_TOKEN}","role":"user","principal":"grafana","story":"dashboards","envs":["dev"],"tools":["health","api_routes","result_read"]}
```

Place it in `server.accessTokens`. Set `DT_GRAFANA_DATASOURCE_TOKEN` to that resolved token. Grafana viewers see data authorized to this configured account; they do not automatically receive their own dt identity. For private retained results, the datasource account must own that same story. Use a separate datasource/account for a different access boundary.

| GET endpoint | Data |
| --- | --- |
| `/api/grafana/data/health?env=dev` | Full retained Consul service-health rows |
| `/api/grafana/data/routes?service=orders` | Cached observed/declared API routes |
| `/api/grafana/data/result?id=RESULT_ID&path=/rows` | Owned retained array; no original query replay |

These authenticated endpoints call the normal tool registry, preserving tool/env grants, rate limits and result ownership. They return `{rows,total,sourceView,sourceComplete,truncated,at}`; unknown source completeness remains unknown. Configure Infinity with JSON type, backend parser, `root_selector:"rows"`, table format and the required columns. A Grafana timeseries widget can use retained timestamp/numeric columns, or a backend expression/transform; dt does not invent metric history from point-in-time service checks.

For an existing Grafana, install Infinity and create a datasource with `grafana_datasources` or your usual provisioning. The example expects uid `dev-tool-json` unless overridden. Put authentication in `secureJsonData`, allowed destinations in `jsonData.allowedHosts`, and leave dangerous HTTP methods disabled.

## Example behavior

`grafana_example` builds native stat panels for passing instances, critical checks and known routes; a filterable service-health table; and an API-route explorer table. Dashboard navigation buttons open dt's existing `/api-client` request explorer and environment health page. The health table has a native read-only “Check dt availability” action. This action checks dt's public `/health` endpoint; it does not restart services. Dashboard opening/refresh reads data but never executes the API routes listed in the explorer. Actual API requests are prepared and explicitly sent in the existing API client, with its normal authorization.

Code-mode calls preserve dashboard URLs in `views` and expose them as links in the code result. Direct `grafana_dashboard` calls request inline display when embedding is enabled.

Embedding is opt-in (`embed:true`). The bundled Grafana allows frames. External Grafana must permit embedding and browser authentication/cookies; Grafana Cloud or an identity proxy may prohibit iframes. With `embed:false`, tools return the normal dashboard URL without requesting inline display. Grafana performs rendering; existing dt view sandboxes are unchanged.

## Disposable live example

Start a separate Grafana with Infinity, then run this against it (a **fresh** home is required):

```sh
DT_GRAFANA_URL=http://127.0.0.1:3300 \
DT_GRAFANA_PUBLIC_URL=http://127.0.0.1:3300 \
DT_GRAFANA_PASSWORD=your-password DT_GCX=/path/to/gcx \
node dev/grafana/demo.cjs --home /tmp/dt-grafana-demo-new \
  --port 4000 --backend http://host.docker.internal:4000 \
  --public http://127.0.0.1:4000
```

The demo starts mock Consul services, an actual dt server, an Infinity datasource and the example dashboard. It queries no production environment. Its local dt fixture trusts the demo network; use scoped tokens for real deployments. Linux Docker requires `--add-host host.docker.internal:host-gateway` on the Grafana container. Do not run the demo against an existing instance unless you intend to create its named datasource/dashboard there; creation refuses conflicting names/uids. Stop the fixture with Ctrl-C; Grafana resources remain available for inspection and explicit CRUD.

Sources: [GCX](https://github.com/grafana/gcx/tree/v1.9.1), [GCX authentication](https://github.com/grafana/gcx/blob/v1.9.1/docs/sources/authentication.md), [Infinity configuration](https://grafana.com/docs/plugins/yesoreyeram-infinity-datasource/latest/configure/), [Grafana data links and actions](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/configure-data-links/).

For mixed UI/API/Elasticsearch/Postgres bug exploration, use [general investigation notebooks](investigation-notebooks.md). They can automatically capture recent replay inputs and publish a frozen Grafana report.
