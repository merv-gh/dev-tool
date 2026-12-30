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

## Work on a task

**Explorer** opens the actual checkout. Save a source file to make its contents visible to MCP. If the picker is empty, create or open a checkout through the `dt` tool first. For example, call it with `{"name":"workspace_create","arguments":{"name":"payments"}}`. Only registered workspaces appear in the picker.

**Dev-tool → Task Context** lists the checkout's linked context files, playbooks and recorded runs. Use **Select Task Context…** to create or switch contexts. Save open edits before switching. If another client updates a note or script, reopen it to resolve a revision conflict.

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

The test seeds two checkouts via MCP, checks native and virtual file saves, runs a deliberate mismatch and a passing comparison against retained receipts, switches folders and verifies a saved visualization. It uses no external services. The [container integration test](code-server.md#reproduce-the-integration-test) exercises HTTP, PostgreSQL and Kafka together.
