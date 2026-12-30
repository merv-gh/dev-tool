# One dev-tool for a trusted user

**Implemented on the single-user branch.** Built on the Rust preview at `bec6c45`. The [earlier comparison](executor-comparison.md) measured `4a5ab33`.

Run **one MCP server on the laptop**. The laptop is already a worker. Add a Linux PC when you need its CPU, Docker or network. A job has two independent choices, **where it runs** and **where it connects from**. Either machine can do either job.

## Start on the laptop

Start the laptop binary with the existing config. With no workers configured this is the entire setup.

```sh
dt --config ~/dev-tool
```

The folder must contain `config.json`. Passing that file directly works too. Keep `.env`, per-environment files and scripts in the same home.

To let [desktop VS Code](vscode.md) manage the process, install the VSIX and run **Dev-tool: Set Up Local dt…** once. Choose your config folder. You can skip the terminal command in this mode.

Register `http://127.0.0.1:4000/mcp` as a Streamable HTTP server. Set `DT_PORT` to change the laptop port. This listener serves only MCP. For a retained view, pass its final URL component as `id` to `result_read`. Use the legacy launcher if you want the admin site and HTML views.

To build the standalone executable from this branch, use Rust and an official Node 24 installation with its license file. Run these from the root of a fresh checkout.

```sh
npm ci --ignore-scripts
npm run build
node native/embed.cjs
native/target/release/dt --config ~/dev-tool
```

To include SSH deployment in a source build, download both `install_worker.sh` and `dt-worker-linux-x64.tar.gz` from the same trusted release and run `DT_WORKER_RELEASE=/path/to/downloads node native/embed.cjs`.

The executable extracts the matching runtime to a private temporary directory and removes it on normal shutdown. Local-only use needs no SSH, Docker, external Node or Rust after building. Git and project-specific build tools may still be necessary. The development build from `cargo build --manifest-path native/Cargo.toml` uses installed Node and the checkout's `dist`.

## Add a worker

Use a trusted Linux x86-64 host with a systemd user session, OpenSSH and Docker Engine with Compose for builds. Verify that the laptop can connect using noninteractive SSH and a known host key. For a custom port or identity use a host alias in your SSH config.

Run **Dev-tool: Deploy Worker over SSH…** in desktop VS Code, or use the laptop release binary directly.

```sh
dt deploy-worker me@pc --config ~/dev-tool --name pc
```

The command sends the bundled installer and worker archive over SSH. It keeps laptop settings and secrets local. After the worker passes its health check, dt adds `execution.workers.pc.ssh` to the regular `config.json` file and leaves execution defaults alone. The folder defaults to `DT_HOME` or the current directory and the name defaults to `pc`. Repeat the command with the same name and destination to update the worker. Restart a separately managed laptop process after registration. The VS Code extension restarts its own process automatically.

For manual installation instead, run **one** of these on the worker, then register it yourself. The second includes Open WebUI.

```sh
wget -qO- https://github.com/merv-gh/dev-tool/releases/latest/download/install_worker.sh | sh
wget -qO- https://github.com/merv-gh/dev-tool/releases/latest/download/install_worker.sh | sh -s -- --webui
```

The installer pins the archive digest, keeps the service key and UI data across reinstalls, and rolls back a failed worker health check. Without Docker it supports proxy-only startup. Rerun after installing Docker to prepare build images. The worker service is `dt-personal.service`. Use `journalctl --user -u dt-personal.service` for logs. Open WebUI listens on the worker's loopback port 3000. Use `ssh -N -L 3000:127.0.0.1:3000 me@pc` from the laptop to open it at `http://127.0.0.1:3000`. The laptop must stay running.

For manual setup or to change defaults, edit the execution section of the laptop config and restart dt. Here the PC builds and uses the laptop VPN. Remove the `box` entry if there is only one PC.

```json
{
  "execution": {
    "workers": {
      "pc": { "ssh": "me@pc" },
      "box": { "ssh": "me@box" }
    },
    "runOn": "pc",
    "networkVia": "local"
  }
}
```

The laptop exposes one MCP tool, `dt`, which uses the existing registry for dispatch and validation. Its description teaches `tool_search` and `tool_describe` so clients can discover operations through the same tool. Open WebUI uses that same endpoint through SSH.

```json
{"name":"dt","arguments":{"name":"test_run","arguments":{"workspace":"orders"},"runOn":"pc","networkVia":"box"}}
```

This example shows the `params` field of an MCP `tools/call` request. The outer `name` is the MCP tool. The inner `name` selects an existing operation. Overrides apply to one invocation. Existing multi-tool clients keep their current entry point during migration.

| Operation | Placement in this branch |
| --- | --- |
| `test_run` | Select laptop native execution with direct networking, or a Linux worker with any supported provider. Remote snapshots require a committed Git workspace. |
| `test_targets` | List configured placements. Pass a remote ID as `probe` and `profile` as `node`, `gradle` or `maven` to check availability. |
| `pg_query` | Runs on the laptop. For a single TCP host, selects the DNS and TCP provider with `networkVia`. The query still uses the configured Postgres connection and read-only transaction. |
| Other operations | Run as before on the laptop. Explicit unsupported overrides fail. Global execution settings apply to test placement and the network default for `pg_query`. They do not tunnel unrelated tools. |

When changing settings, restart the laptop process. Poll a prior test by passing only its `job` to `test_run`. Keep the original SSH destination configured for recovery. The journal for each destination lives under `cache/personal-runs`. No local build runs on behalf of a disconnected worker.

## Three things to remember

```mermaid
flowchart TD
    Clients["Laptop client or optional Open WebUI"] --> MCP["One dt tool on laptop"]
    MCP --> Registry["Existing operations"]
    Config["Config · read once per revision"] --> Registry
    Registry --> Store["Storage · laptop owns durable state"]
    Registry --> Exec["Execution · resolve runOn and networkVia"]
    Exec --> Local["Embedded worker"]
    Exec -->|SSH| PC["PC worker"]
    Exec -->|SSH| Box["Box worker"]
```

| Boundary | Owns | Keep out |
| --- | --- | --- |
| Config | Read `config.json`, `.env` and existing environment files into one snapshot. Resolve defaults and validate worker names. | Caller, role, UI, probes, registry imports, generated pairing configs |
| Storage | Resolve paths once from the config folder and existing `DT_HOME`, `DT_CACHE_DIR` and `DT_WORK_DIR` conventions. Keep catalogs, projects, canonical workspaces, results and job history on the laptop. | Worker selection, SSH sessions, deriving paths from a UI account |
| Execution | Resolve a plan, stage inputs, run, cancel, reconnect and collect results. Use one worker interface for an in-process call or SSH. | Reading app config again, owning the catalog, deciding which human is calling |

Worker disks hold scratch space, reusable build caches and pending run receipts until collected. Only the execution machine gets the required workspace snapshot and task inputs. The network provider gets connection requests and traffic. Neither needs a copy of the config folder.

Keep the current Node registry behind the Rust launcher while extracting these boundaries. A single binary download does not require rewriting hundreds of operations first.

## Startup

```mermaid
sequenceDiagram
    participant C as MCP client
    participant L as Laptop dt
    participant W as Installed worker
    participant U as Optional Open WebUI
    L->>L: Load config, open storage, start embedded worker
    L->>L: Listen on loopback and expose dt
    C->>L: Local calls can start
    opt Each configured SSH host
        L->>W: Connect and check protocol and capabilities
        W-->>L: Report available runtimes and network support
        opt WebUI installed
            L->>W: Reverse forward to the same MCP endpoint
            U->>W: Connect through local gateway
            W->>L: Forward MCP over SSH
        end
    end
```

Start remote connections in the background. A missing PC leaves local work usable. Report the affected host and reason when selected. The laptop must be running for remote MCP calls. SSH verifies the host and carries private traffic. Keep listeners on loopback or private sockets. No dt accounts, roles or manually supplied access tokens are needed. Anyone on the trusted laptop or connected worker with access to the private MCP listener can use the enabled operations. Service credentials and any private integration secrets remain separate.

## Routing

Resolve each field in order of call override, config default, then built-in default. `runOn` defaults to `local` (the laptop). `networkVia` defaults to `direct` (the execution machine's own network). A named provider equal to the execution machine means direct. Reserve `local`, `direct` and `offline`. The existing `env` still selects data and service settings.

| runOn | networkVia | What happens |
| --- | --- | --- |
| local | direct | Native laptop process using its normal routes, including any active VPN |
| pc | direct | PC build using the PC network through its own provider. The laptop still relays the stream. |
| pc | local | PC build reaching private dependencies through the laptop |
| local | pc | Laptop pg_query reaching a database visible from the PC |
| pc | box | PC build reaching a service visible from the box |
| pc | offline | PC build with external networking disabled by the runtime |

**Example with two remote machines.** The laptop reuses two SSH connections. The PC needs no SSH key for the box. Only the box resolves the private hostname and opens the destination socket.

```mermaid
sequenceDiagram
    participant L as Laptop dt
    participant A as PC
    participant B as Box
    participant S as Private service
    L->>A: Start run 42 with workspace snapshot
    A->>L: Open stream for private host and port
    L->>B: Relay stream over existing SSH connection
    B->>B: Resolve hostname here
    B->>S: Open TCP connection
    S-->>B: Response
    B-->>L: Relay bytes
    L-->>A: Deliver bytes
    A-->>L: Report and receipt for run 42
```

- Use the provider's own routes for the final connection. Never follow its default proxy again. Keep control traffic, loopback and job-local services such as Testcontainers separate from external connections.
- Start with DNS and IPv4 TCP. Use an explicit per-call connector for supported clients and the managed Linux network runtime for builds. A native child can use a proxy only when its adapter supports the requested routing, including DNS. No system route changes or global proxy variables.
- Validate capabilities before dispatch. Unsupported tunnelling, unenforceable offline mode or a missing provider returns an error. Never quietly use another network or rerun a job. A VPN must already be connected. Selecting a host alone cannot guarantee a particular VPN interface.
- Keep cache lookups and workspace metadata local. Use placement for executable work. Reject explicit overrides an operation cannot honor. Polling, cancellation and recovery use the saved run ID and original machine even after config changes.

## What changed in each stage

| Stage | Implementation | Checks |
| --- | --- | --- |
| 1. Config | `lib/placement.js` validates names, defaults and overrides. `getTests()` returns configured values. Java preparation checks the actual placement separately. | Placement table, protected compilation and config dependency graph |
| 2. Local | `native/src/personal.rs` launches one registry and a private catalog reader. `lib/personal.js` maps the MCP envelope to the existing tools. | One advertised tool, search, describe, cached read, real Node test, retained result after restart |
| 3. Worker | `native/src/coordinator/peers.rs` gives each host a journal, broker and SSH session. Builds reuse existing snapshot, dispatch, recovery, evidence and rootless Docker code. | Synthetic remote build, history and polling after a default change |
| 4. Network | `broker/provider.rs` uses the existing DNS and IPv4 TCP protocol. `lib/peer-socket.js` separates Postgres connections by provider. | Two simultaneous exits, database handshake, disconnected provider, real OpenSSH reverse forwarding |
| 5. Packaging | `native/embed.cjs` builds the laptop executable. `native/worker-release.cjs` builds the archive and version-specific installer. The native workflow publishes after tagged builds pass. | Standalone executable and isolated installer lifecycle with mocked Linux commands |
| 6. Compatibility | Personal discovery, editor test commands, task placement and compilation use the same target decisions. The protected launcher remains available. | Existing local suite, independent personal suite and Rust tests |

### Migration limits

Personal mode only needs a local `config.json`, for example `{"envs":{"local":{}}}`. The `dt --config` launcher ignores inherited server keys, security profiles, network trust and runner credentials or URLs. The shipped template works with the explicitly blank `DT_API_KEY=` in its sibling `.env`.

Use the [protected launcher](native-executor.md) for homes with a team profile, configured access tokens or API keys, paired targets or runner URLs. Existing team homes, pinned VPN policies, database leases and owner-scoped workspaces stay separate. No accounts, workspaces or credentials are merged or rewritten. Do not remove protections from a shared installation to make it work in personal mode.

Worker routing supports the managed Linux build network and individual supported connectors. It cannot redirect arbitrary native processes, change OS routes or establish a VPN. The worker service uses fixed loopback ports 4101 and 4102 and accepts SSH reverse forwards on 14000 and 14200. Use one session per worker host. Laptop-side ports for peer connections are allocated dynamically.

### Reproduce the checks

```sh
cargo test --locked --manifest-path native/Cargo.toml
cargo build --locked --manifest-path native/Cargo.toml
node --test test/placement.test.js test/independent/personal.cjs native/personal-install.test.cjs
npm run test:local -- --concurrency 5
npm run build:check
```

The [independent suite](../test/independent/README.md) uses disposable homes, protocol fixtures and local OpenSSH. A synthetic worker confirms dispatch and return traffic. A real Linux build with VPN, an installed systemd service and the Open WebUI container still need host-level verification.

## Verification on Intel macOS

The six stages were checked separately on this branch. Counts overlap because later runs repeated earlier checks.

| Stage | Observed result |
| --- | --- |
| 1 | 17 placement, Node target, native runner and workspace checks passed. Config's mutually reachable group returned to 3 modules. |
| 2 | 5 checks passed, including startup from an isolated home, actual Node execution and retained result reads after restart. |
| 3 | 12 checks passed including the worker fixture and legacy protected launcher tests. |
| 4 | 61 Rust tests passed. The two-worker and disconnected-peer cases passed with synthetic provider endpoints. |
| 5 | The embedded development executable passed 5 end-to-end checks. The installer lifecycle test passed with mocked Linux services. |
| 6 | The full local JS run across 228 files passed 1,690 tests with 16 skipped. Rust passed 61 tests. The optimized standalone binary, placement and installer run passed 11 checks including empty PATH startup and SIGTERM cleanup. Formatting, Clippy, documentation links and bundle freshness passed. |

The protected-mode comparison was rerun against `525b331` using the implementation at `3818e27`. All case outcomes matched the earlier recorded results, including the known failures. Baseline and laptop each passed 84/87, and the worker passed 93/99. See [the earlier review](executor-comparison.md) for individual failures. This rerun compared behavior only. The coverage figures in the review are historical.
