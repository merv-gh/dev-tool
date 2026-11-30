# Interactive Postgres notebooks

Open **`/notebooks`** (also linked from Pages and API explorer). A notebook contains explanatory text, editable SQL cells, typed inputs and output columns. Start with **New example**, choose a configured environment/database, then run one cell or all cells. The three examples inspect the connection, filter synthetic order rows with bound parameters, and aggregate the matching orders. Synthetic rows live in a read-only `VALUES` expression; no fixture tables are created.

**Save** and **open** never query a database. **Run** saves the current draft revision first and explicitly executes the selected cells. SQL uses `$1`, `$2`, etc.; cell `params` contains literal values or exact `{"$param":"inputName"}` references. Input values are never interpolated into SQL, database names or environment names. Existing Postgres read-only transactions, timeouts, tool/environment grants and rate limits apply.

Runs cap each cell at 1,000 rows and the normal Postgres byte budget. The UI shows at most 200 rows per cell, states when it is a preview/truncated query, and links to the raw retained result. Tool output is compact by default; `all:true` returns every retained cell row, subject to model transport limits. A `read` receipt bridges to the exact run. Editing a cell labels prior output as stale. Errors are reported per cell; an empty result and a failed query remain distinct.

## Tool and code mode

`pg_notebook` is available in the `grafana` tool profile and through discovery. It reuses revisioned page storage; private notebooks are principal/chat scoped. Admins may save a shared definition with `scope:"shared"`; results always remain in the executing identity's scope. Existing saved-page storage budgets and optimistic revision checks apply.

```js
const example = await tools.pg_notebook({action:"example",env:"dev",db:"orders"});
const saved = await tools.pg_notebook({action:"save",id:"order-lab",
  expected_revision:null,definition:example.definition});
return await tools.pg_notebook({action:"run",id:"order-lab",revision:saved.revision,
  cell:"orders",params:{minimum:100,status:"paid"},all:true});
```

Example definition shape:

```json
{
  "version": 1,
  "title": "Order lookup",
  "description": "Bound, read-only order lookup",
  "env": "dev",
  "db": "orders",
  "inputs": {"order_id":{"type":"number","label":"Order ID","default":42}},
  "cells": [{
    "id":"order",
    "title":"Order details",
    "description":"Inspect a single order",
    "sql":"select id, status, total::float8 as total from sales.orders where id = $1 limit 10",
    "params":[{"$param":"order_id"}],
    "columns":[{"field":"id","label":"Order","format":"number"},
      {"field":"status","label":"Status"},
      {"field":"total","label":"Total","format":"number"}]
  }]
}
```

The table/schema in this definition is illustrative: discover your actual catalog first. Inputs support `string`, `number` and `boolean`, labels, defaults and optional scalar choices. SQL cells are independent: they share inputs, not transactions, temporary tables or preceding cell output. There are at most 12 cells/inputs. Saving edits requires `expected_revision` from the current get. Saved notebooks also appear in Pages.

## Publish native Grafana dashboards

Configure [Grafana/GCX and the Infinity datasource](grafana.md). In the notebook's publishing settings, set the **dt URL reachable from Grafana** (default `http://dt:4000`) and datasource uid (default `dev-tool-json`). Click **Publish to Grafana**, then confirm sharing the SQL definition and input defaults.

Publication requires dt admin, the `grafana_dashboard` tool grant and Grafana write permissions. Publishing pins an immutable definition revision and creates native Grafana table panels plus textbox/dropdown variable controls. Changing a Grafana input requeries those published SQL cells through Infinity. Opening the published dashboard executes its read-only queries under the **datasource account's dt permissions**, not the notebook author's identity. Grant that dedicated account only `pg_query` and the required environments. Database credentials stay in dt config; the datasource's dt token stays in Grafana `secureJsonData`.

The authenticated endpoint `/api/grafana/notebook?revision=HASH&cell=CELL&input=value` accepts only declared input values and a published revision. It cannot accept SQL, database, environment or tool overrides. Ordinary notebook drafts and saved result rows are not exposed by this endpoint. Publication shares the definition, not a frozen data snapshot. Review SQL, descriptions and defaults before publishing; don't put credentials in them. Dashboard viewers see the live query data authorized to the datasource account. Grafana authentication/anonymous settings determine who can see that dashboard.

```js
return await tools.pg_notebook({action:"publish",id:"order-lab",share:true,
  dtUrl:"http://dt:4000",datasourceUid:"dev-tool-json"});
```

The result includes a direct Grafana URL and a short dt redirect:

```text
/n/order-lab
/n/order-lab?order_id=1042
/notebooks?id=order-lab&grafana=1&order_id=1042
```

Only declared inputs are forwarded, as Grafana `var-<name>` values. `/n/order-lab?var-order_id=1042` works too. The short link requires normal dt authentication and redirects to the configured Grafana host; it grants no access. Direct Grafana URLs can use `?var-order_id=1042` (or `&var-order_id=1042` when another query parameter is present). Grafana variable values are percent-encoded in the Infinity URL, decoded/type-checked by dt, then bound to SQL parameters. See [Grafana URL variables](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/create-dashboard-url-variables/).

Editing/saving a notebook does not change the published dashboard. To republish, get `grafana_dashboard({uid:"nb-order-lab"})`, then supply its `version` as `expectedVersion` to `pg_notebook` publish (or the version field in the UI). Grafana rejects stale versions. The short link follows the last successful publish; existing dashboard query URLs remain pinned to their explicit revisions. Old published revisions remain addressable to authenticated accounts with the relevant query/environment grants. The edit link opens the source notebook and may be private to its author/chat. Delete dashboards/datasources through the existing Grafana CRUD tools; retained publication definitions are preserved.

## Disposable working example

Use a disposable Postgres database and a Grafana with Infinity installed, then:

```sh
PG_DEMO_URL=postgres://USER:PASSWORD@127.0.0.1:5432/lab \
DT_GRAFANA_URL=http://127.0.0.1:3300 \
DT_GRAFANA_PUBLIC_URL=http://127.0.0.1:3300 \
DT_GRAFANA_PASSWORD=your-password DT_GCX=/path/to/gcx \
node dev/grafana/notebook-demo.cjs --home /tmp/dt-notebook-new \
  --port 4001 --backend http://host.docker.internal:4001 \
  --public http://127.0.0.1:4001
```

This creates its own named Infinity datasource and dashboard, and prints editor/short/Grafana URLs. `--id another-lab` selects a different short name. The home must be new; Grafana refuses existing resource conflicts. The local demo trusts its network: use authenticated scoped datasource credentials in real deployments. Linux Grafana Docker needs `--add-host host.docker.internal:host-gateway`. Ctrl-C stops dt and its database connections; its dashboard/datasource remain for inspection and explicit deletion.

The opt-in `test/pg-notebooks.live.test.js` uses `DT_TEST_NOTEBOOK_PG_URL`, `DT_TEST_GRAFANA_URL`, `DT_TEST_GRAFANA_PASSWORD` or `DT_TEST_GRAFANA_TOKEN`, and `DT_TEST_GCX`. Grafana must reach the test server on `host.docker.internal` (override its host with `DT_TEST_NOTEBOOK_HOST`). It tests real bound filters, aggregates, read-only enforcement, code mode, publication, redirects and Infinity result frames, and deletes only resources it creates.

For mixed UI/API/Elasticsearch/Postgres bug exploration, use [general investigation notebooks](investigation-notebooks.md). They can automatically capture recent replay inputs and publish a frozen Grafana report.

Saved and executed notebooks also return a `view` link to a visual notebook
player, separately from the live editor `url` and raw `sourceView`. Open WebUI
embeds it through the usual OpenAPI inline protocol; the same link opens directly.
The player contains sortable tables and numeric charts, with explicit preview and
source coverage labels. **Show all retained rows** expands table previews without
running SQL. Code mode renders the latest notebook snapshot inline as well.


Use `/play/<id>` to edit SQL and inputs, run one cell, run from a cell onward, or
run all. Ctrl/⌘ + Enter runs a cell; Shift + Enter advances to the next. Edited
SQL saves a new revision. Earlier retained results are labelled as reused;
downstream results clear after a single-cell run. Changed inputs or code clear
previous execution state. `pg_notebook({action:"run",id,cells:["orders","totals"]})`
executes an ordered subset directly. Opening the player runs no SQL; every run
uses current Postgres and notebook grants.
