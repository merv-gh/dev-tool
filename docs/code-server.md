# Dev-tool in code-server

For a local checkout, start with [desktop VS Code and the local dt binary](vscode.md).

Open an existing dev-tool checkout in the native Explorer. Use the Dev-tool sidebar for task files, saved playbooks and recorded runs. A checkout can have several contexts, and a context can link several checkouts.

![Live code-server showing the checkout, playbook and a failed ledger check](screenshots/workspace-live-run.png)

## Start on the checkout host

Use the trusted, local, single-user configuration. This Compose launcher targets Linux x86-64 with Docker Compose, curl, a current Node.js and the project dependencies installed with `npm ci`. Start in the repository root. Set `DT_HOME` to an **absolute** path containing your `config.json` and `.env` and use the same Compose project as your existing checkout volumes.

```sh
export DT_HOME=/absolute/path/to/config-folder
./extensions/vscode/up.sh
```

The launcher builds the bundle and extension, downloads the pinned code-server release on first use and starts the IDE with its dependencies. Docker checks the release digest. Keep the standard container paths for `dt-work` and `dt-git`. The overlay enables a private socket on the dt container, so first use may recreate that container. Keep the overlay in subsequent Compose commands that manage dt.

Open [code-server](http://127.0.0.1:8080). The default IDE port is 8080, configurable with `DT_IDE_PORT`. For a remote server, forward that port with SSH. For example, run `ssh -N -L 8080:127.0.0.1:8080 user@your-host` on your laptop. Read the generated password in a private terminal on the server with the same Compose project selected.

```sh
./run.sh -f extensions/vscode/compose.yml exec ide \
  sed -n 's/^password: //p' /home/coder/.config/code-server/config.yaml
```

The password and settings persist in the IDE volume. The browser gets access to the code-server terminal, the shared checkouts and the local tool process through its extension. Only use this setup with trusted users, repositories and extensions. The IDE mounts neither the dt config directory nor the Docker socket. It does have the authority of the local operator. The backend refuses the IDE socket in token-based or non-local configurations.

If the browser restores an existing folder in **Restricted Mode**, the extension is disabled. Check the folder identity before using **Manage → Trust**. A new browser profile may ask again.

## Work on a task

See the [shared sidebar and command guide](vscode.md#browse-the-sidebar) for catalog browsing, environment selection, playbook composition and Joern analysis.

1. Use `workspace_open` or `workspace_create` in dev-tool if the list is empty. Press **F1 → Dev-tool: Switch Workspace…**. Select the checkout by repository, ID or task title. Review the folder trust prompt. Save dirty tabs before switching.
2. Open **Dev-tool → Task Context**. One linked context opens automatically. Choose **Select Task Context…** to switch or create another. Task notes come from the context file store. The editor saves UTF-8 files through `context_write`. Use **Refresh Task Context** after another client adds files. Reopen an externally changed file before editing again.
3. **Playbooks & Scripts** shows saved scripts whose first collection component matches the context ID, workspace ID or service. For example, save `pay-184/refund-check` with `script_save` to list it under context `pay-184`. **Open Saved Playbook…** also finds shared scripts. Saving JSON updates that shared definition for other clients.
4. Choose **Run Playbook…** with the script open or click its play icon. Supply parameters as JSON or text. Review the steps and confirm. Use configured secrets in tools, never in the JSON or prompts. Runs can change external systems. The saved top-level revision is pinned. Inherited hooks, called scripts and live services can change between runs.
5. Under **Run results**, reopen a capture to inspect its checks and retained step previews. A historical marker means the saved playbook changed or disappeared. Opening the capture never repeats the calls. If a timeout or retention failure occurs, check the task history and service state before trying again.
6. For an existing visualization, select its named **Dev-tool** command and paste a matching saved `/show/<id>` URL or ID. This uses the local retained record and built-in renderer. Custom views stay in Admin. Interactive views that need host navigation or a live server bridge can have limited functionality inside the sandbox.

## What runs where

```mermaid
flowchart LR
  Browser --> IDE[code-server]
  IDE -->|Explorer, Git| Checkout[(dt-work and dt-git)]
  IDE -->|Task Context and palette| Extension
  Extension -->|private Unix socket| DT[dev-tool]
  MCP --> DT
  DT --> Checkout
  DT -->|context and script tools| Storage[(Config folder)]
  DT -->|context_run → script_run| Tools[Existing tool registry]
  Tools --> API
  Tools --> PostgreSQL
  Tools --> Kafka
  Tools --> Results[(Retained results)]
  Storage -->|recorded calls| Views[Existing notebook and JSON views]
  Results --> Views
  Views -->|sandboxed tab| IDE
```

The extension runs on the checkout host. It checks the real folder against the workspace registry and binds each virtual file URI to a workspace and context. Switching opens one native folder in the same window. Network selection, remote routing and tool execution stay with dev-tool. This integration does not discover workspaces owned by other hosts or private WebUI principals.

## Reproduce the integration test

Use an empty, disposable Compose project. The following recipe uses a controlled HTTP endpoint with two receipts, a real PostgreSQL server, a Kafka broker, Kafka UI, Consul and Elasticsearch. It creates checkouts and writes test data. The checkout host needs the prerequisites above. The Playwright client needs Chromium.

```sh
export DT_HOME="$(mktemp -d)" COMPOSE_PROJECT_NAME="dt-ide-test-$$"
printf 'COMPOSE_PROFILES=testdb\nDT_SEMANTIC_ENABLED=0\nDT_PORT=24400\nDT_IDE_PORT=24808\n' >"$DT_HOME/.env"
cat >"$DT_HOME/config.json" <<'JSON'
{"envs":{"lab":{"postgres":{"payments":"postgres://dt:dt@testdb:5432/postgres"},"defaultDb":"payments","kafkaUi":"http://kafka-ui:8080","consul":"http://consul:8500","elasticsearch":{"hosts":["http://elasticsearch:9200"]}},"empty":{}},"tools":{"starters":false},"server":{"securityProfile":"local"}}
JSON
./extensions/vscode/up.sh
ide_compose() {
  ./run.sh -f extensions/vscode/compose.yml -f extensions/vscode/test-stack.yml "$@"
}
ide_compose up -d testdb broker kafka-ui refund-api consul elasticsearch
# Wait for both servers to accept connections before seeding the empty database.
until ide_compose exec -T testdb pg_isready -U dt -d postgres; do sleep 2; done
until ide_compose exec -T broker /opt/kafka/bin/kafka-topics.sh --bootstrap-server broker:9092 --list; do sleep 2; done
sh extensions/vscode/seed-stack.sh ./run.sh -f extensions/vscode/compose.yml -f extensions/vscode/test-stack.yml
results=$(mktemp -d)
ide_compose exec -T ide sed -n 's/^password: //p' /home/coder/.config/code-server/config.yaml >"$results/password"
node extensions/vscode/live-smoke.cjs "$results" "$results/password"
rm -f "$results/password"
ide_compose down --volumes
```

For a remote host, run the browser step on your laptop over SSH forwards for ports 24400 and 24808. Transfer the generated test password privately and keep the results directory local. Remove the disposable project only after the browser finishes.

The test edits source and notes, verifies tool reads, saves and reloads a playbook, runs it through the palette, reopens its capture, switches checkouts, runs inline, opens a retained JSON view and creates a sibling task context. Each run compares HTTP, SQL, Kafka and a retained baseline. For order 1042 the ledger reports 5000 cents against 4200, so exactly one check should fail. All six checks should pass for order 1043.

The panel checks exercise cached browsing, live queries, a switch to an empty environment, an offline rebuild, TLA+ rendering, resource comparison and playbook creation and editing. By default TLA+ uses declared steps. For a live graph, enable the semantic service in the test stack and set `DT_PANEL_JOERN=1` for the browser step. This creates a separate checkout, indexes the Java payment fixture with Joern, then opens the flow map and TLA+ path for `submit`. To reuse a previously indexed payment fixture, set `DT_PANEL_ANALYSIS` to its retained analysis ID instead.

The earlier full-stack SSH validation also enabled every root Compose profile. It checked the 14 running services and five successful one-shot jobs in an isolated project. The runner had no host Docker socket. Open WebUI setup used a test model name with no external inference. This exercised the IDE and tool calls end to end, with health or startup checks for auxiliary services.
