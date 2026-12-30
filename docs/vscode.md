# VS Code and a local dev-tool

Use your existing desktop VS Code and one running `dt` process. The extension and MCP clients share the same config, checkouts, saved playbooks and task history. Docker, code-server, a worker and a browser are all optional.

## Start

1. Install [dev-tool-workspaces.vsix](https://github.com/merv-gh/dev-tool/releases/latest/download/dev-tool-workspaces.vsix) through **Extensions → … → Install from VSIX…**.
2. Run **F1 → Dev-tool: Set Up Local dt…**. Enter the absolute path to your trusted config folder, use the folder button, or paste the path to `config.json`. Press Enter.
3. Open the Dev-tool sidebar. **Switch Workspace…** opens a registered checkout.

You only need to run setup once. A tagged release VSIX downloads the matching executable for macOS (Intel or Apple silicon), Linux x64 or Windows x64 from that same GitHub release. The offline VSIX carries the binary for its target platform. Both verify the size and SHA-256 digest pinned in the extension before installing to VS Code's global storage. A verified cached copy works offline. No administrator access, shell startup scripts or PATH changes are needed.

Choose a folder that already contains `config.json`. For example, enter `~/dev-tool` for this layout.

```text
~/dev-tool/
  config.json
  .env
  .env.lab
  scripts/
  cache/
```

The extension remembers the folder path in your VS Code profile. On Windows, VS Code's global storage under AppData holds the verified executable. Setup never copies your config or secrets there. dt reads `config.json`, the sibling `.env` and any relative `envFile` or `envFiles` in place. Choose a trusted folder because it can contain executable plugins.

When VS Code starts dt or deploys a worker, it sets `DT_PORT` from **Dev Tool › MCP Port** and keeps `DT_SSH_CONFIG` for SSH aliases. Other inherited `DT_*` variables are ignored. Put any `DT_*` values that your config references in the folder's `.env`. Ordinary environment variables such as `PATH` and `JAVA_HOME` still work.

On later launches the extension starts dt automatically, or reuses the process serving that home. It reports a conflict if another config is already using the port. **Stop Local dt** turns off automatic startup and stops only the process this window started. Closing the owning window also stops that process. For multiple windows or agents that need to stay connected independently of the editor, use a separately managed process.

### Troubleshooting local startup

If setup reports that a server requires authentication, check **Dev Tool › MCP Port** in User Settings. Pick a free port, reload the window and run setup again. The desktop extension checks that port for a running MCP server before starting one.

To check startup independently of your service settings, create a new folder with only this `config.json` and select it in **Set Up Local dt…**.

```json
{"envs":{"local":{}}}
```

Personal mode needs no `server` or `tests` section. The shipped template also works with the blank `DT_API_KEY=` in `.env.example` copied to `.env`. Keep explicitly protected servers, legacy test targets and runner URLs in their existing installations.

To upgrade from v0.3.4, install the new VSIX over the existing extension and reload the window. If setup previously failed, run **Dev-tool: Set Up Local dt…** again with your original folder. No AppData cleanup or separate binary install is needed.

### Windows x64

Install `dev-tool-workspaces-win32-x64.vsix` in desktop VS Code for a fully offline installation of dt. The small release VSIX also supports downloading the Windows executable on first use. Choose a folder such as `C:\Users\me\dev-tool`. Spaces are fine. You can paste the path without quotes. Install Git for Windows if you need to create or open Git checkouts. You do not need WSL, Docker, Node or a separate web UI to run dt.

### Optional Linux worker

Run **Dev-tool: Deploy Worker over SSH…**, enter a verified SSH alias or `user@host`, then choose a worker name and confirm. Use a Linux x64 host with a running systemd user session. The laptop needs OpenSSH with noninteractive access. The Windows OpenSSH client works too. Docker and Compose on the worker enable builds. Otherwise the worker provides a network proxy.

This installs the bundled worker and updates the selected config after the health check. Save edits and let running tasks finish first. The extension restarts its local process when registration changes. For a manually started dt, restart it yourself. Choose the worker with `runOn` or `networkVia` as described in [worker setup](single-user-runtime.md#add-a-worker).

### Use Kilo Code for chat

1. Install the Kilo Code extension and select a model in Kilo. Start dt using the instructions above.
2. Run **F1 → Dev-tool: Connect Kilo Code…**. Check the displayed config path and port, then choose **Connect**. The setup notification also offers this action when Kilo is installed.
3. In **Kilo Code → Settings → Agent Behaviour → MCP Servers**, check that `devtool` is connected. If needed, reload the window. Ask Kilo to "Use devtool_dt with name workspace_list and arguments {} to list my checkouts. Do not edit anything."

![Kilo Code showing devtool connected after switching workspaces in VS Code](screenshots/workspace-kilo.png)

Both extensions use the same local process. Kilo handles the model, chat and tool permissions. Dev-tool provides the sidebar, playbooks, visualizations and one MCP tool. You can omit Open WebUI entirely. A worker remains optional. Install it without `--webui` if you want remote execution or network access.

The command adds the following entry to the user-level [Kilo MCP config](https://kilo.ai/docs/automate/mcp/using-in-kilo-code) in `~/.config/kilo/kilo.jsonc` or the existing `kilo.json`. It respects `XDG_CONFIG_HOME`. A project config can override this setting. The command keeps existing providers, permission rules, comments and other servers. It refuses to overwrite an unrelated or disabled `devtool` server. If both global config filenames exist, edit the active file yourself.

```json
{
  "mcp": {
    "devtool": {
      "type": "remote",
      "url": "http://127.0.0.1:4000/mcp",
      "enabled": true,
      "oauth": false,
      "timeout": 150000
    }
  }
}
```

The Kilo entry applies across projects and uses the port configured in VS Code. Only connect a trusted model and review tool calls. Results can enter the model's context. Rerun the command if you change the MCP port. Remove the entry or disable the server in Kilo to disconnect. Stopping dt leaves the Kilo setting in place. Code-server uses its private dt socket and omits the desktop connector.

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
  Agent[Kilo Code or other MCP client] -->|one dt tool| MCP
  Agent --> Model[Configured model]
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

To build a Windows offline package on a different host, supply the matching standalone Windows x64 binary.

```sh
./extensions/vscode/package.sh --offline win32-x64 /path/to/dt.exe
```

To test with an installed Kilo extension, set `DT_KILO_EXTENSION` to its installation directory for the managed desktop test. For a tool call through the Kilo runtime, run the following against a disposable dt fixture with a local file store named `test` containing `from-dotenv.txt`. This uses a temporary Kilo home and a local model fixture that requests `files_list` and checks the result.

```sh
node extensions/vscode/kilo-smoke.cjs /path/to/kilocode.kilo-code/bin/kilo 4000 from-dotenv.txt
```
