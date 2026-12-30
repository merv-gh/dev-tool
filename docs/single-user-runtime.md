# One dev-tool for a trusted user

**Refactoring plan, not a released interface.** The proposed commands, config and downloads below describe the goal. The starting point is `codex/rust-executor` at `bec6c45`. The [earlier comparison](executor-comparison.md) measured `4a5ab33`.

Run **one MCP server on the laptop**. The laptop is already a worker. Add a Linux PC when you need its CPU, Docker or network. A job has two independent choices, **where it runs** and **where it connects from**. Either machine can do either job.

## What I type

Start the laptop binary with the existing config. With no workers configured this is the entire setup.

```sh
dt --config ~/dev-tool/config.json
```

For a remote worker, run one of these once on a trusted Linux host with SSH access. The second includes Open WebUI. These are **future release URLs**.

```sh
wget -qO- https://github.com/merv-gh/dev-tool/releases/latest/download/install_worker.sh | sh
wget -qO- https://github.com/merv-gh/dev-tool/releases/latest/download/install_worker.sh | sh -s -- --webui
```

Add one optional section to the laptop config and run the same laptop command. Here the PC builds and uses the laptop VPN. Remove the `box` entry if there is only one PC.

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

Expose one MCP tool, `dt`, at the laptop's loopback `/mcp` endpoint. Reuse the registry's existing dispatch and validation. Its description teaches `tool_search` and `tool_describe` so clients can discover operations through the same tool. Open WebUI uses that same endpoint through SSH.

```json
{"name":"dt","arguments":{"name":"test_run","arguments":{"workspace":"orders"},"runOn":"pc","networkVia":"box"}}
```

The outer `name` is the MCP tool. The inner `name` selects an existing operation. Overrides apply to one invocation. Existing multi-tool clients keep their current entry point during migration.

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

Start remote connections in the background. A missing PC leaves local work usable. Report the affected host and reason when selected. The laptop must be running for remote MCP calls. SSH verifies the host and carries private traffic. Keep listeners on loopback or private sockets. No dt users, roles, access tokens, manual pairing secrets or UI-specific execution rules in this flow. Service credentials and any private integration secrets remain separate.

## Routing

Resolve each field in order of call override, config default, then built-in default. `runOn` defaults to `local` (the laptop). `networkVia` defaults to `direct` (the execution machine's own network). A named provider equal to the execution machine means direct. Reserve `local`, `direct` and `offline`. The existing `env` still selects data and service settings.

| runOn | networkVia | What happens |
| --- | --- | --- |
| local | direct | Native laptop process using its normal routes, including any active VPN |
| pc | direct | PC build using the PC network |
| pc | local | PC build reaching private dependencies through the laptop |
| local | pc | Laptop operation reaching a service visible from the PC |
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

## Refactor in small steps

| Step | Change in the Rust branch | Exit check |
| --- | --- | --- |
| 1. Break the dependency cycle | Remove the `test-targets.webui()` call from `lib/config.js:getTests`. Pass settings and runtime capabilities into one pure resolver. Make discovery, compile checks and execution use it. | Config cannot reach the registry. The same inputs produce the same plan from CLI, MCP and UI. |
| 2. Build the local path | Add `dt --config` in `native/src/bin/dt.rs`. Open the existing store once. Wrap the Node registry with the single MCP tool. Start the embedded worker with no SSH dependency. Bundle the Node payload for local smoke tests. | On a clean laptop, one binary and command can discover tools, read a fixture catalog, run a native task and recover its result after restart. |
| 3. Add one PC | Replace generated user profiles and synthetic `lab-*` targets in `native/connect.cjs` and `native/session.cjs` with the worker map. Adapt `lib/native-runner.js` and local execution to the same run contract. Keep Rust dispatch, journal, verified evidence and per-run rootless Docker. | Run the same fixture locally and on the PC. Confirm direct, offline and PC through laptop routing. Disconnect mid-run and recover exactly one receipt. |
| 4. Generalize the connection | Replace the exactly-one-worker check and fixed forwards in `native/src/coordinator.rs` with a session per host and private sockets or allocated ports. Split provider-side DNS and connect from relay in `native/src/broker/`. | Laptop through PC and PC through box reach a fixture visible only to the selected provider. Concurrent jobs choose different exits. Loss of one exit never causes a direct retry. |
| 5. Finish distribution | Extend `native/package.cjs` and the native workflow from CI archives to versioned GitHub releases. Turn `native/provision-worker.sh` into the release installer and make `native/compose.pc.yml` opt-in. | Test fresh install, repeated install, rollback, UI off/on and version mismatch without a source checkout. |
| 6. Retire duplicated paths | Remove UI/account branches from the new runtime in `lib/test-targets.js`, `tools-code.js`, workspace editor and task harness. Retire pairing scripts after migration. | No role or token needed for any single-user operation. Existing protected deployments still enforce their original settings. |

**Release contract.** Publish a platform-specific laptop executable embedding the matching Node runtime and `dist` payload, extracted into a private versioned cache if needed. No separate Node, Rust, Git checkout or Docker for MCP startup. Use system SSH for remote machines. Report missing build tools per operation. The Linux installer fetches the matching worker release, verifies it against the release manifest, activates it atomically, starts a user service and rolls back a failed health check. Keep UI data across upgrades. Check Docker prerequisites only for features that use it.

**Migration.** Keep the old launcher and its access checks intact while migrating. Never implicitly open a protected profile in trusted mode. Import legacy targets explicitly, preserving offline defaults, database needs and VPN restrictions. Reject unmapped restrictions. Preserve owner-scoped data and original files, with a reversible mapping to the selected personal workspace. Do not merge accounts. Any future shared-user policy belongs at the request boundary.

**Verification.** Extend the [independent suite](../test/independent/README.md) with a single-user profile. Check one advertised tool, search and describe, operation results, persisted state and the routing table above. Use isolated DNS and per-host test servers to record who actually connected. Keep identity tests for the old profiles. Track known failures separately and compare coverage per runtime. The earlier loopback measurements do not verify SSH, VPN, Docker or installation.

**First PR** — extract the pure resolver and its table tests. Keep the existing launcher working. Enable only local/direct behavior initially in the new path. Add remote combinations as their runtime checks pass. No scheduler, peer mesh, account system or full Rust port is needed for that first change.
