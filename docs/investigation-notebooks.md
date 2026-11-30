# Investigation notebooks and reproducible bug reports

Open `/investigations`, or follow **Investigation notebooks** from SQL notebooks, Pages or API explorer. A notebook can move through UI replay, HTTP API, Postgres and Elasticsearch, with notes, typed inputs, references to previous cells and explicit checks. The existing SQL notebook remains available at `/notebooks` / `pg_notebook`.

## Small, discoverable tools

| Task | Tool | Required input |
| --- | --- | --- |
| Save recent bug exploration automatically | `save_investigation` | A title is sufficient after replayable work in this chat |
| Read the saved definition or frozen evidence | `read_investigation` | `id` or `run` |
| Find a reusable report | `find_investigations` | None; optional `q`, `runs:true`, `all:true` |
| Reproduce the issue | `reproduce_issue` | Notebook `id`; omit cell selection to run all |
| Publish a frozen report in Grafana | `publish_investigation` | `id`, `run`, explicit `share:true`; admin |

`tool_search({query:"reproduce bug report"})` discovers these tools; `tool_describe` exposes their exact contracts. `/mcp?profile=investigations` and `/openapi/investigations.json` offer focused discovery and execution. Profiles never grant permissions. The standard dt agent prompt tells agents to save exploration before finishing a bug investigation. Other clients need that prompt or equivalent instructions; tooling cannot force an arbitrary model to save its work.

```js
// After you have investigated through normal dt tools:
const saved = await tools.save_investigation({title:"Order status mismatch",
  report:"Order 42 is open in the API but paid in the database."});
const notebook = await tools.read_investigation({id:saved.id});
// Partial edits preserve the captured cells and report.
await tools.save_investigation({id:saved.id,expected_revision:notebook.revision,
  checks:[{id:"api-bug",cell:"api",path:"/response/body/value/status",
    equals:"open",intent:"bug"}]});
return await tools.reproduce_issue({id:saved.id,all:true});
```

Use actual cell IDs from the saved definition. Automatic IDs use `api`, `pg`, `elastic`, `ui` (then `pg2`, etc.), and preserve call order. New names are derived from titles or supplied explicitly. New saves can omit `expected_revision`; edits require the current revision. `steps` is accepted as an alias for `cells`.

## Automatic capture and its limits

The tool boundary keeps a separate private, bounded buffer of exact replay inputs. It does not reconstruct SQL from the 600-character operational log preview. It captures `pg_query`, `es_search`, portable `api_request_replay` requests, and replayable saved `ui_trace` recipes. Browser opens can become navigation recipes. A browser click recorded only with a transient element ref becomes an explicit gap: save a portable role/name or selector recipe instead. Describe-only browser calls and run observations do not become actions.

Omitting cells saves the last 12 replayable calls from the current principal/chat, from a 40-entry input buffer. Credentials, redacted placeholders and inputs larger than 64 KiB are omitted with gaps. This is a reviewable draft: it cannot infer the intended bug condition, recover missing capture history, infer stable locators from arbitrary browser refs or invent assertions. Saving and reading never execute application requests. Reproducing an existing notebook does not add its own cells back into the capture buffer.

When a small model supplies non-executable cell summaries instead of omitting cells, saving can hydrate them from exact recent inputs only when there is one unambiguous captured cell of every matching kind and no executable selector to contradict. The result reports `inputCorrection`; saving still executes nothing. Concrete targets and ambiguous matches are never replaced. `capture_recent:false` requires strict explicit definitions. Other invalid drafts return a ready-to-call capture retry without saving bad cells. Review the generated definition before reproducing.

Runtime-only API/UI values are excluded from automatic capture, including values whose names do not look like credentials. Portable `{{password}}` / `Bearer {{token}}` references survive; supply their values through `runtime` at reproduction time. The capture buffer is best effort across concurrent processes, not proof that every exploratory call was recorded.

Notebook definitions and recordings are private to the principal/chat and respect environment grants. They live under `DT_HOME/investigations/`; exact input capture lives under `DT_HOME/investigation-capture/`. Budget: 200 notebooks, 200 runs, approximately 256 MiB indexed state per chat; definitions 128 KiB, results 1 MiB per cell / 6 MiB per run. Nothing is silently pruned. Runtime-only string values are scoped to execution, scrubbed from reports and API exchange echoes, and excluded from saved definitions. Use configured auth profiles or runtime values for secrets; do not put them in SQL, notes or defaults.

## Cells and bindings

| Kind | Arguments | Behavior |
| --- | --- | --- |
| `pg` | `env`, exact `db`, `sql`, `params` | Normal read-only Postgres transaction; `$1` values stay bound. Default 100 rows, maximum 1,000 |
| `elastic` | `env`, `index`, `query`, `size` | Normal `es_search`; default 20, maximum 1,000 hits |
| `api` | `request:{method,url,body}`, optional `params`, `auth_profile` | Normal sanitized API replay; portable request rather than expiring exchange ID |
| `ui` | `recipe:{url,steps}`, optional `params` | Existing isolated Playwright MCP recipe adapter, with stable roles/names or selectors and captured network exchanges |
| `note` | `text` | Explanatory text; no traffic |

UI actions support the existing recipe DSL: `navigate`, `fill`, `click`, `select`, `check`, `press`, `wait`. A configured Playwright MCP with `browser_run_code` is required. Screenshot content is not stored in the general notebook; metadata records whether capture succeeded. Browser cookies stay in the browser session, which is closed after capture.

Exact references preserve types:

```json
{"id":"database","kind":"pg","title":"Load the API order",
 "arguments":{"db":"orders","sql":"select id,status from sales.orders where id=$1 limit 10",
 "params":[{"$cell":"api","path":"/response/body/value/id"}]}}
```

`{"$param":"orderId"}` binds a typed input. CamelCase and snake_case input names work. `{$cell,path}` references only earlier cells; failed or missing dependencies fail the dependent cell rather than inventing a value. Inputs are scalar string/number/boolean definitions with labels/defaults/optional choices. SQL is fixed text; values bind through its parameter array. Environment and database names are fixed, configured selectors.

UI and API adapters retain their usual `{{name}}` value placeholders. Pass nonsecret inputs through `params`; pass named runtime-only strings through `runtime`. No arbitrary JavaScript or unrestricted tool cell is supported.

## Runs, jobs and truthful verdicts

`reproduce_issue({id})` runs all cells in definition order. `cells:["api","pg"]` selects a subset; results state selected and omitted cells. Grants and effects are preflighted before any cell starts. UI replay and non-GET/HEAD API requests require `allow_actions:true` for that run. Authorize only the intended actions; a missing flag blocks the whole run before any reads or mutations start.

A run returns a job. If running, follow its supplied `next` call with the same `job`; never start another reproduction to poll it. `job_cancel({job})` cancels owned execution and browser/database work. Optional `request_id` makes retrying the same request identity reuse the prior job, including completed results; different arguments with that identity are rejected. The UI supplies a fresh retry identity per click. Interrupted/unknown effects must be reconciled, not automatically replayed.

Checks use JSON pointers into full cell data. `right:{cell,path}` compares two observations instead of a literal `equals`. `intent:"correctness"` is the default; `intent:"bug"` explicitly identifies the undesired condition being reproduced.

| Evidence | Verdict |
| --- | --- |
| No checks | `observed` |
| Correctness checks only | `checks-passed` or `checks-failed` |
| All explicit bug checks match | `bug-observed` |
| A complete observed value does not match a bug condition | `not-reproduced` |
| Failed execution, unrun/missing referenced data | `inconclusive` |

Execution status (`completed`, `failed`, `cancelled`) is separate. Missing fields are inconclusive even when a literal comparison might otherwise treat absence as a mismatch. Positive observed values can support a bug check despite an unrelated truncated search; this never proves overall source completeness. Independent UI/API/database/search observations are not a transactional snapshot and equality does not prove causality.

## Compact output with raw evidence

| Before / ambiguous convention | Notebook result |
| --- | --- |
| An Elasticsearch `totalHits:80` beside 50 rows | `retainedRows:50`, `reportedTotal:80`, `complete:false` on the cell |
| Successful tool transport treated as reproduced bug | Separate execution status, explicit checks and recorded verdict |
| All raw JSON repeated on every read | Compact cell summaries; `all:true` exposes retained cell data |
| Reading evidence accidentally reruns the workflow | `read_investigation({run})` and `result_read` read frozen data only |
| A partial run looks like the whole notebook | Explicit `selectedCells` and `omittedCells` |

`output.status` and `scope` describe the returned presentation. `all:true` means all retained data for the selected run; source/query caps and model context limits remain. A `sourceView` plus exact `result_read` receipt bridges raw evidence. Checks evaluate full retained cell data before compact presentation. Large actual/expected check values carry a labeled preview; the full value remains in the relevant cell data. Compact reports expose authoritative `retainedRowsByCell` with `rowCountScope:"all-retained-cell-data"`; upstream totals are kept in the full/raw view. Always count retained rows, never the upstream `reportedTotal`, when asked about stored data.

## Grafana publication

Configure [Grafana/GCX/Infinity](grafana.md). `publish_investigation({id,run,share:true})` explicitly shares a selected finished run's bounded recorded evidence and definition. It requires dt admin, `grafana_dashboard` and Grafana write permission. Republish requires `expectedVersion` from `grafana_dashboard({uid:"iv-NAME"})`. Short `/i/NAME` links point to the last successful publication; `/n/NAME` remains the live SQL notebook dashboard route.

Native Grafana panels show report notes, a step summary and explicit checks. They query `/api/grafana/investigation?publication=HASH&dataset=cells|checks` through server-side Infinity authentication. The dedicated datasource account needs `read_investigation` plus the recorded environments. This explicit shared snapshot is available to that account without ownership of the original private run. Grafana visibility is governed by its own authentication settings.

Refreshing the report never reruns UI, API, Elasticsearch or Postgres. To collect new evidence, explicitly reproduce again and publish the selected new run. Publication is a frozen report, while [Postgres notebook dashboards](postgres-notebooks.md) can query live parameterized SQL.

## Working example and verification

`dev/grafana/investigation-demo.cjs` accepts a fresh `--home`, optional `--port`, `--backend`, `--public`, `--id`; set `PG_DEMO_URL`, `ES_DEMO_URL`, and the normal Grafana/GCX variables. Use disposable databases: it creates its own named Elasticsearch index/document, Infinity datasource and Grafana dashboard. It starts an illustrative API/UI fixture, collects API/PG/ES exploration, automatically saves the notebook, runs explicit checks and publishes the report. A separate saved UI recipe is ready for a configured Playwright MCP; that optional UI replay is not automatically executed. SQL observations use a read-only expression and create no tables. The demo trusts its local network; real deployments need scoped tokens. Stopping dt leaves named fixture/publication resources for explicit inspection and cleanup.

`test/investigations.test.js` covers cross-cell binding, full retained arrays, conservative verdicts, effect/grant preflight, automatic exact-input capture, owner/env isolation, CAS edits, retry/job observation, runtime echo redaction, and frozen publication. `test/investigations.live.test.js` uses real HTTP API, Postgres, Elasticsearch and optionally Grafana/Infinity. Set `DT_TEST_INVESTIGATION_PG_URL`, `DT_TEST_INVESTIGATION_ES_URL`, and the existing `DT_TEST_GRAFANA_*` / `DT_TEST_GCX` variables. UI recipe execution has deterministic adapter-fixture coverage; no real UI browser-rendering claim is implied.

`dev/eval-investigations.cjs` compares Qwen 4B navigation with native verb tools against a single action-based interface using the same production backend. It checks automatic capture/edit/replay, frozen reads without effects, default effect blocking, missing-evidence verdicts and retained-row counts. Its adapters are synthetic; this measures tool navigation and report handling, separately from live system integration.

The [Qwen 4B comparison and raw evidence](benchmarks/investigations/README.md) records the final 10/10 native-tool result, 4/10 action-tool control, earlier failures and the retained-count output refinement.

## Inline visualization and standalone snapshots

`save_investigation`, `read_investigation` and completed `reproduce_issue` results
return `view`, a retained `/play/<id>` visual notebook. OpenAPI delivers it through
the same inline-response protocol as other result views, including calls through
`tool_execute`. Open WebUI embeds the snapshot in chat; the identical URL opens
it separately. Code mode includes the latest notebook visualization inside its
own result and keeps links to all host-tool views.

Snapshots show sortable tables, selectable numeric bar charts, API responses,
UI state, checks, coverage gaps and expandable cell evidence. The initial table
shows at most 200 rows, with **Show all retained rows**; charts explicitly show
at most the first 50 rows. Retained row counts and upstream totals are separate.
Source coverage is labelled complete, partial/truncated or unknown. The raw
`sourceView` / `result_read` bridge still contains all retained evidence.

Opening a view never queries a source or replays an action. A definition-only
view says **not run**. `url` opens the interactive editor; `view` opens the replayable
player; published Grafana reports retain their existing `/i/<name>` URL.
These are authenticated, owner-scoped retained links, subject to normal result
retention. Set `server.publicUrl` to a browser-reachable URL for Open WebUI.


## Replay cells like a notebook

The `/play/<id>` player starts with recorded results and never runs on open.
Edit a cell and press **Run cell**, **Run from here**, or **Run all cells**.
Ctrl/⌘ + Enter runs the focused cell; Shift + Enter runs and selects the next.
Inputs are editable JSON, and execution refreshes tables and charts in place.
Edited code is saved with optimistic revision checks before execution. Runtime
credentials stay in memory and are cleared when submitted.

A single-cell run can reuse completed earlier cells from the preceding run when
code and typed inputs match. Reused outputs show their original run identity;
downstream outputs are cleared and missing check evidence stays inconclusive.
Code or input changes clear this state: run prerequisites again before dependent
cells. Each execution creates a new immutable run and result URL; old evidence
is preserved. `reproduce_issue({id,cells:["pg"],base_run:"..."})` exposes the same
stateful replay contract to models. Omit `cells` and `base_run` for a fresh run all.

The player uses an authenticated fixed application host, while `/show/<id>` stays
a sandboxed read-only snapshot with a replay link. A result link permits reading
its recorded evidence; it cannot grant execution access. Replay rechecks the
current identity, story, environment and tool grants. UI and API writes require
an explicit checkbox for each run. If Open WebUI blocks session cookies, the
player accepts your dt access token in memory for that tab, or opens separately.
Grafana publications continue to read frozen evidence without replay on refresh.
