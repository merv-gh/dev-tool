# VS Code and a local dev-tool

Use your existing desktop VS Code and one running `dt` process. The extension and MCP clients share the same config, checkouts, saved playbooks and task history. Docker, code-server, a worker and a browser are all optional.

## Start

1. Install `dev-tool-workspaces.vsix` once through **Extensions → … → Install from VSIX…**. You can also use `code --install-extension /path/to/dev-tool-workspaces.vsix`.
2. Run the matching [standalone binary](single-user-runtime.md) with your trusted single-user config.

   ```sh
   dt --config ~/dev-tool/config.json
   ```

3. In a local VS Code window, press **F1 → Dev-tool: Switch Workspace…**. Select a registered checkout and review the folder trust prompt. The extension is disabled in Restricted Mode. Use **Dev-tool: Refresh Task Context** if dt started after VS Code.

The extension connects to `http://127.0.0.1:4000/mcp`. No extension-specific credentials or socket configuration are needed. For a different port, set `DT_PORT` when you start dt, change **Dev Tool › MCP Port** (`devTool.mcpPort`) in VS Code user settings, then reload the window. An editor running on an SSH host or in a development container treats that host as local.

## Browse the sidebar

One Dev-tool icon opens eleven native views. Collapse unused views, drag the headers to reorder them or use the sidebar menu to hide them. Press **F1** and type **Dev-tool** for the same commands, including **Browse Kafka** and **Browse Joern & TLA+**.

| View | What you can do |
|---|---|
| Task Context | Select the workspace and environment, edit linked notes and inspect attached references |
| Playbooks & Scripts | Create or edit JSON, browse shared scripts and run a reviewed definition |
| Run Results | Reopen task captures without executing them again |
| PostgreSQL | Browse cached tables, views and functions grouped by database and schema, inspect dependencies and run read-only SQL |
| Kafka | Inspect cached topics, read messages or check consumer lag |
| Elasticsearch | Inspect cached mappings, search an index or check cluster health |
| Consul | Inspect cached registrations or request current instances and health |
| API Requests | Browse indexed routes and review a complete request before sending it |
| Services | Browse cached passport entries and request a service passport |
| Joern & TLA+ | List or index analyses, search symbols, trace paths, compare revisions and draw TLA+ paths |
| Storage & Indexes | Inspect storage, browse the complete catalog, refresh sources or list file stores |

**Select Environment…** changes the shared catalog and live service target in this VS Code workspace. The current environment appears in the headers. Stored scripts keep their own arguments, including any explicit environment. Passports, saved scripts and file stores can be shared across environments.

**Reload Cached Panels** rereads the cache. **Refresh Index… → index** rebuilds the catalog and usage index from stored snapshots. Choosing a source such as **pg** or **kafka** fetches fresh data after confirmation. **all** refreshes configured live sources. The storage view lists the individual refresh options. Long-running refreshes and semantic analyses follow the returned job ID.

**Search Cached Catalog…** supports terms such as `pg: refunds` and `kafka: order`. Use **Next page…** for larger indexes. Right-click a resource to inspect it, copy its reference, compare catalog lines across environments, attach a snapshot to the task, or add a step to a playbook. Calling an action from the palette first opens a cached resource picker. A comparison describes indexed metadata and counts, not live data.

**Add Resource to Playbook…** opens editable tool arguments. A new playbook is saved under the selected task. For an existing script, the editor inserts a step for review. With Auto Save enabled, you confirm before insertion because the shared definition may change immediately. With manual saves, you can review the edit before saving. Check targets and URLs before running. For example, an API route may have only a path and require an explicit host. Keep credentials in the configured services.

### Joern and TLA+

Use **Joern · List Retained Analyses** to find an analysis ID. If the semantic worker is configured, **Joern · Index Workspace…** can analyze the current checkout. For an existing entry, use **Draw TLA+ Path…** with an input such as the following.

```json
{"analysis":"<retained analysis ID>","entry":"submit","waitMs":30000}
```

Authored `steps` work without Joern. An analyzed path is static evidence. Inspect **Assumptions and unresolved effects** to see where coverage ends. **Open retained visualization** also opens existing flow maps, path traces, comparisons and coverage reports by view ID.

![Code-server rendering an entry-to-exit flow map from the Java payment fixture](screenshots/workspace-joern.png)

![The TLA+ path player for the same payment method in code-server](screenshots/workspace-tla.png)

## Work on a task

**Explorer** opens the actual checkout. Save a source file to make its contents visible to MCP. If the picker is empty, create or open a checkout through the `dt` tool first. For example, call it with `{"name":"workspace_create","arguments":{"name":"payments"}}`. Only registered workspaces appear in the picker.

**Dev-tool → Task Context** lists the checkout's linked files. The next two views hold its playbooks and recorded runs. Use **Select Task Context…** to create or switch contexts. Save open edits before switching. If another client updates a note or script, reopen it to resolve a revision conflict.

**Run Playbook…** opens the saved definition for review and asks for its inputs. Confirm only when ready to execute. The play icon in the sidebar runs the same command. **Open Saved Playbook…** includes shared collections. Editing a shared script changes it for all clients. Use configured secrets in tools, never in the JSON or prompts.

**Run results** reopens recorded evidence without repeating calls. Choose a named visualization command such as **Dev-tool: JSON** to display a matching retained view. Paste its ID or the full `/show/<id>` URL. The extension extracts the ID locally. The personal listener does not serve web pages.

![Desktop VS Code showing a saved playbook and its intentionally failed receipt check](screenshots/workspace-desktop.png)

## How it connects

```mermaid
flowchart LR
  Editor[Desktop VS Code] -->|native file reads and saves| Checkout[(Local checkout)]
  Editor --> Extension[Dev-tool extension]
  Extension -->|dev-tool/ide| MCP[dt on loopback /mcp]
  Agent[MCP client] -->|one dt tool| MCP
  MCP --> Checkout
  MCP --> Registry[Existing tools and renderers]
  Registry --> Files[(Task files, playbooks and evidence)]
```

The desktop client checks the `dev-tool/ide` capability at initialization. This MCP extension carries complete editor documents and rendered results outside model response budgets. Chat clients still see one callable tool. Older builds and the legacy HTTP server lack this capability. Any process with access to the trusted local MCP listener can make the same requests. Keep it on loopback.

For the optional [code-server deployment](code-server.md), the same VSIX code uses the private socket already configured by Compose. The extension never starts another dt process.

## Build and test from source

Build the [standalone executable](single-user-runtime.md#start-on-the-laptop) from this branch first. With project dependencies installed, package the extension and run the test from the repository root.

```sh
./extensions/vscode/package.sh
node extensions/vscode/desktop-smoke.cjs
```

The package is written to `extensions/vscode/out/dev-tool-workspaces.vsix`. The test uses the installed `code` CLI, a fresh VS Code profile and a temporary dt config. It needs a graphical desktop and a free port. Pass `DT_PORT=24882` to test a custom port. Set `DT_BINARY` or `VSCODE_CLI` to override the executable paths.

The test seeds two checkouts via MCP, checks native and virtual file saves, runs a deliberate mismatch and a passing comparison against retained receipts, switches folders and verifies a saved visualization. It checks all eleven panel headers, switches environments, rebuilds a cached index, opens a declared TLA+ path and creates and edits playbooks from a topic. It uses no external services. The [container integration test](code-server.md#reproduce-the-integration-test) exercises HTTP, PostgreSQL, Kafka, Elasticsearch, Consul and optionally Joern.
