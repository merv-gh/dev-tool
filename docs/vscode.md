# VS Code and a local dev-tool

Use your existing desktop VS Code and one running `dt` process. The extension and MCP clients share the same config, checkouts, saved playbooks and task history. Docker, code-server, a worker and a browser are all optional.

## Start

1. Install `dev-tool-workspaces.vsix` through **Extensions → … → Install from VSIX…**.
2. Run **F1 → Dev-tool: Set Up Local dt…**. Enter the absolute path to your trusted config folder, use the folder button, or paste the path to `config.json`. Press Enter.
3. Open the Dev-tool sidebar. **Switch Workspace…** opens a registered checkout.

You only need to run setup once. A tagged release VSIX downloads the matching executable for macOS (Intel or Apple silicon), Linux x64 or Windows x64 from that same GitHub release. The offline VSIX carries the binary for the machine it was built on. Both verify the size and SHA-256 digest pinned in the extension before installing to VS Code's global storage. A verified cached copy works offline. No administrator access, shell startup scripts or PATH changes are needed.

Choose a folder that already contains `config.json`. For example, enter `~/dev-tool` for this layout.

```text
~/dev-tool/
  config.json
  .env
  .env.lab
  scripts/
  cache/
```

The extension remembers the folder in its local VS Code profile. The existing dt config loader reads variable references from the sibling `.env` and resolves per-environment files, including `envFile` and `envFiles`, relative to that folder. The extension leaves those files in place. Only choose a trusted home because it can contain executable plugins.

On later launches the extension starts dt automatically, or reuses the process serving that home. It reports a conflict if another config is already using the port. **Stop Local dt** turns off automatic startup and stops only the process this window started. Closing the owning window also stops that process. For multiple windows or agents that need to stay connected independently of the editor, use a separately managed process.

### Use a running server

If you already start dt yourself, skip setup. The extension connects to `http://127.0.0.1:4000/mcp`. Run **Dev-tool: Refresh Task Context** if dt started after VS Code. Either form works.

```sh
dt --config ~/dev-tool
dt --config ~/dev-tool/config.json
```

For a different port, change **Dev Tool › MCP Port** (`devTool.mcpPort`) in VS Code user settings and reload the window. The extension sets `DT_PORT` when it starts dt. For a manually started process, set `DT_PORT` in the launching shell. An SSH or container extension host treats that machine as local. The supplied code-server container uses its existing socket and hides the desktop setup commands.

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
  Extension -->|first setup| Cache[Verified executable]
  Cache -->|start with config folder| MCP
  Extension -->|dev-tool/ide| MCP[dt on loopback /mcp]
  Agent[MCP client] -->|one dt tool| MCP
  MCP --> Config[config.json and .env files]
  MCP --> Checkout
  MCP --> Registry[Existing tools and renderers]
  Registry --> Files[(Task files, playbooks and evidence)]
```

The desktop client checks the `dev-tool/ide` capability at initialization. This MCP extension carries complete editor documents and rendered results outside model response budgets. Chat clients still see one callable tool. Older builds and the legacy HTTP server lack this capability. Any process with access to the trusted local MCP listener can make the same requests. Keep it on loopback.

For the optional [code-server deployment](code-server.md), the same VSIX code uses the private socket already configured by Compose. In this mode Compose owns the dt process.

## Build and test from source

Build the [standalone executable](single-user-runtime.md#start-on-the-laptop) from this branch first. With project dependencies installed, package the extension and run the test from the repository root.

```sh
./extensions/vscode/package.sh --offline
DT_SETUP_TEST=1 node extensions/vscode/desktop-smoke.cjs
node extensions/vscode/desktop-smoke.cjs
```

Local packaging defaults to offline mode. The first run tests installation, automatic startup and shutdown. The second attaches to an existing server and verifies it stays running. The package is written to `extensions/vscode/out/dev-tool-workspaces.vsix`. The test uses the installed `code` CLI, a fresh VS Code profile and a temporary dt config. It needs a graphical desktop and a free port. Pass `DT_PORT=24882` to test a custom port. Set `DT_BINARY` or `VSCODE_CLI` to override the executable paths.

The test seeds two checkouts via MCP, checks native and virtual file saves, runs a deliberate mismatch and a passing comparison against retained receipts, switches folders and verifies a saved visualization. It checks all eleven panel headers, switches environments, rebuilds a cached index, opens a declared TLA+ path and creates and edits playbooks from a topic. It uses no external services. The [container integration test](code-server.md#reproduce-the-integration-test) exercises HTTP, PostgreSQL, Kafka, Elasticsearch, Consul and optionally Joern.
