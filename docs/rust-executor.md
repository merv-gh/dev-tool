# Rust executor and remote container plan

**Proposal · 29 December 2026 · baseline `525b331`**

[Migration checklist](research/rust-executor-parity.csv) · [Delivery gates](#delivery-gates) · [Current deployment](operator-guide.md)

Run one native `dt` on the work laptop. It owns MCP, the existing configuration,
credentials, authorization, scheduling and durable results. Put Open WebUI, JVM
builds, disposable environments and memory-heavy analysis on the larger PC.
Start with a Linux worker, either on the PC itself or in a Linux VM on it.
Windows and macOS are first-class **coordinator** targets from the first build.

The **first useful milestone** is a Gradle test submitted from Open WebUI on
the PC. It runs there against a disposable dependency, streams progress to the
laptop and returns a report that survives reconnects. Then enable one approved
private HTTPS dependency. Ship that workflow before finishing the rest of the port.

The [native executor preview](native-executor.md) implements a first slice of
this design. Use its guide and sample configuration for the current transport,
target permissions and limitations. The sections below describe the intended
end state. No measurements were taken on the two machines.

## What to move first

The [current stack](../docker-compose.yml) can put WebUI, Chromium, a JDK,
Gradle daemons, Docker test services, scratch PostgreSQL and optional Joern on
one laptop. The optional semantic container alone has a **26 GiB limit**.
That limit says nothing about actual usage. Measure resident memory, swap and
Docker VM pressure before attributing the slowdown to Node.

| Existing evidence | Engineering consequence |
| --- | --- |
| [Gradle fixture](gradle-workspace-performance.md) recorded 9.362 s for a warm clean/check plus test and 5.681 s with incremental state. | Keep the worker checkout and caches warm. Measure a one-file edit separately from first sync. |
| [Container fixture](testcontainers-workspace-performance.md) recorded 62.454 s sequential, 51.080 s bounded parallel and 8.380 s with warm private leases. | Measure dependency starts and Spring contexts. Parallel startup alone left substantial overhead on this fixture. |
| [Runner](../lib/runner.js) accepts a command and absolute working directory. [Test execution](../lib/testrun.js) also reads files and reports locally. Compose mounts the same work and build volumes in both processes. | Changing `DT_RUNNER_URL` alone leaves source, wrapper, helper, report and path dependencies unresolved. [Docker bind sources belong to the daemon host](https://docs.docker.com/engine/storage/bind-mounts/). |
| [Admission](../lib/limit.js), [jobs](../lib/jobs.js), [execution](../lib/execution.js) and [parallel flows](../lib/automation-flow.js) already manage fairness, cancellation and ownership in one process. | Carry these semantics into a durable scheduler. Add worker reservations, reconciliation and cross-host cancellation. |
| [Service environments](service-environments.md) already have supervision, leases, prewarming, evidence and debugging. [Native test fixtures](test-execution-targets.md) explicitly reject remote placement. | Port the former and extend the latter only after worker-local binding and isolation tests. |

Those timings are historical results from specific fixtures. The rollout below
separates the gains from moving load, retaining caches and changing languages.

## Buy or build

| Candidate | What it provides | Decision for this deployment |
| --- | --- | --- |
| [Docker Engine API](https://docs.docker.com/reference/api/engine/) with [Bollard](https://docs.rs/bollard/latest/bollard/struct.Docker.html) | Rust client and versioned container, volume, network, event and log operations | Use on the worker. Negotiate the API version, probe required capabilities and keep the existing lease model. |
| [Docker Compose projects](https://docs.docker.com/compose/how-tos/project-name/) | Named stacks that can coexist on one host | Ship the long-running PC services as Compose profiles. Offer reviewed, versioned project templates for fixed topologies. Use Engine directly for dynamic leases. |
| [Portainer API](https://docs.portainer.io/api/access) and [Edge Agent](https://docs.portainer.io/admin/environments/add/docker/edge-async) | Operator dashboard, permission-scoped API and an agent tunnel for managing an environment | Optional for monitoring the PC or deploying its static stack. The Edge tunnel serves Portainer management. Gradle still needs an application connection to the VPN, and dt still needs owner checks, cancellation and cleanup. Avoid two controllers editing the same lease. |
| [Testcontainers for Java](https://java.testcontainers.org/supported_docker_environment/continuous_integration/dind_patterns/) and [Rust](https://rust.testcontainers.org/quickstart/testcontainers/) | Project-driven dependencies and short-lived test fixtures | Keep Java support for existing projects. Use the Rust library for integration tests. A lease that survives a process exit needs its own journal and recovery. |
| [OpenSSH forwarding](https://man.openbsd.org/ssh) | Local and reverse TCP forwards over a laptop-initiated connection | First choice if permitted. Use fixed authenticated endpoints and a small policy component for per-run access. Avoid building a new tunnel transport. |
| [Tailscale alongside a VPN](https://tailscale.com/docs/reference/faq/other-vpns) | Optional private path between the two machines | Use only on an approved network if direct SSH is unavailable. VPN filters, address ranges and DNS may conflict. Limit access to the worker endpoint. Keep subnet routing and exit nodes off. |

For a single PC, install Docker, Compose and an approved SSH server. Portainer
is optional. Reconsider a cluster scheduler when multiple independent workers,
quotas across teams or host failover become actual requirements.

## Two hosts and three traffic paths

```mermaid
flowchart LR
  subgraph PC["Larger PC · Linux host or VM"]
    UI["Open WebUI"] --> G["UI gateway"]
    W["Rust worker"] --> D["Docker Engine"]
    D --> J["Gradle / test JVM"]
    J --> F["Private fixtures"]
    J --> S["Lease relay"]
    W --> H["Joern / browser / other tools"]
  end
  subgraph L["Work laptop · Windows or macOS"]
    C["Rust dt · MCP, policy, jobs"] --> A["Local state and DT_HOME"]
    C --> V["Approved VPN services"]
    B["Route broker"] --> V
  end
  G -->|"1 · MCP or OpenAPI"| C
  C <-->|"2 · jobs, blobs and events"| W
  S -->|"3 · granted TCP stream"| B
```

Arrows show application traffic. The laptop initiates the SSH connection to the
PC. The PC needs a reachable, policy-approved SSH endpoint. Neither machine
needs a public MCP listener. Bind the forwarded ports and their targets to loopback.
Example ports below are illustrative and configurable.

| Path | Forward and caller | Boundary |
| --- | --- | --- |
| 1. Chat → executor | Reverse forward PC `127.0.0.1:14000` to laptop `127.0.0.1:4001`. | A restricted dt listener serves MCP and an optional compatibility subset of OpenAPI and results. Exclude Admin, unrestricted proxy routes and worker control. |
| 2. Executor → worker | Local forward laptop `127.0.0.1:14100` to PC `127.0.0.1:4101`. | An authenticated worker API accepts typed work and streams output and artifacts back. It also exposes narrowly scoped adapters for PC services. Docker stays on the PC. |
| 3. Job → approved service | Reverse forward PC `127.0.0.1:14200` to laptop `127.0.0.1:4201`. | A broker accepts worker-authenticated, expiring grants for named routes. It resolves the configured name using laptop DNS and opens the destination socket there. |

### Crossing the container boundary

On the Linux host, a small gateway process without Docker permissions exposes
separate Unix sockets for UI and each lease.
Bind only the relevant socket directory into a gateway container on the UI
network or a relay on the lease bridge. The host process connects to the PC
loopback forwards. WebUI calls `https://dt-gateway:8443/mcp` over its private
network. Job containers see only the relay's declared DNS aliases. A container's
own loopback cannot reach the host's forwarded ports. Never rely on
`host.docker.internal` reaching a loopback-only listener. Validate socket
ownership and peer isolation on Linux before claiming Docker Desktop support.

### Pairing

Pin the SSH host key out of band. Use a dedicated account with
forwarding restricted to the declared endpoints, shell sessions, agent and X11
forwarding disabled, and wildcard listeners prohibited. Check the effective
[sshd policy](https://man.openbsd.org/man5/sshd_config.5) and fail on any missing
forward. Require separate credentials for UI, worker and broker even over SSH.
Use provisioned client certificates for worker and broker, support rotation and
revoke grants on unpair. Treat the PC host administrator as trusted with every
source file, result and secret deliberately delivered to that host.

### Open WebUI and other clients

Use [native Streamable HTTP MCP](https://docs.openwebui.com/features/tools/mcp/)
from the WebUI **backend**. Use one registry for HTTP MCP, local stdio, CLI,
OpenAPI and the existing web routes. Test initialization, protocol negotiation,
session separation, tool profiles, progress, pagination and cancellation with
the pinned WebUI image. Preserve today's `2025-03-26` clients in a compatibility
test and validate [transport and Origin behavior](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).
Retain `/openapi.json?deferred=1` for current embeds and discovery until the
MCP path passes the same workflows. Avoid duplicate tool lists in one chat.

* Split [Compose](../docker-compose.yml) into a PC profile and a legacy
  all-in-one profile. Remove the PC's `depends_on: dt`, direct privileged tool
  connections and setup container's full home mount. Supply only model settings,
  the gateway CA and scoped tool credentials. Enable WebUI authentication,
  restrict origins and test reconnect without a WebUI restart.
* Use [team access](operator-guide.md#enable-team-access) for tunneled calls.
  A shared connection token identifies one service principal. Require per-user
  credentials or a verified identity gateway for distinct users. Chat headers
  select stories within the authorized principal. Strip spoofed identity headers.
* Set `server.publicUrl` to an HTTPS address the **browser** can resolve, via
  the restricted UI gateway or the laptop's local viewer. Keep sensitive result
  links out of logs. Test the browser on both machines. Next, register other
  tool containers as scoped clients or worker adapters with separate identities.
  Keep VPN-dependent browser logins local until an isolated route is verified.

### A Gradle test that needs the private VPN

Default to no live routes. First establish that corporate policy permits this
PC to receive source and results and to access the named services through the
laptop. If only compute is permitted, run with offline dependencies and
sanitized fixtures. If code transfer is prohibited, use an approved compute
host inside the permitted boundary. A blocked VPN path must fail closed.

1. `test_run` selects a reviewed target by ID. The laptop checks user, story,
   allowed environment, dependency, access mode, worker identity, deadline and
   current policy. It issues a short grant bound to the run, generation, worker,
   route and traffic limits. A model cannot supply a destination or proxy URL.
2. On the worker, attach the test JVM container and relay to the run's private
   [internal network](https://docs.docker.com/compose/how-tos/networking/).
   Give the relay the exact approved hostname as a network alias and its
   original port. The relay maps each listener to one route. Use distinct
   relay addresses for names sharing a port. Enforce host firewall policy too,
   including DNS, IPv6, host gateways and metadata endpoints.
3. For `https://orders.dev.example:443`, the JVM connects to that alias.
   The host gateway proves its identity and grant to the broker. The broker
   checks the VPN is up, resolves the configured host, validates every chosen
   address against the route's allowed ranges and connects to the checked
   address. Reject ambiguous routes, unauthorized ports and DNS changes outside
   policy. Preserve end-to-end TLS hostname verification, SNI and the approved
   CA. Stream bytes in both directions with bounded buffers and idle timeouts.
4. A TCP grant limits reachability. It **cannot enforce read-only HTTP or SQL**
   or distinguish tenants on a shared endpoint. Require service-enforced
   least-privilege credentials or a laptop-side protocol adapter. Prefer direct
   dt queries for private data. Never forward a general SOCKS proxy or let tests
   use laptop credentials by default.
5. Apply separate policies to Gradle distribution downloads, artifact
   repositories and the forked test JVM. Prefer a seeded offline cache. If
   needed, allow only a reviewed repository mirror and check the wrapper and
   test process separately. [Gradle proxy properties](https://docs.gradle.org/current/userguide/networking.html)
   alone do not configure every library or sibling container. Preload images
   on the PC. Docker daemon pulls do not use a job's network.
6. Close active sockets on expiry, cancellation, revocation or loss of the VPN.
   Apply a heartbeat deadline on both ends. Record route ID, job, bytes,
   duration and denial reason without payloads or credentials. On loss, report
   interrupted or unknown effects. Never replay a live operation automatically.

Start with HTTPS. Add PostgreSQL only with a restricted database role and
verified TLS. Keep Kafka disposable by default. A live Kafka client discovers
[advertised broker addresses](https://kafka.apache.org/41/configuration/broker-configs/),
so every returned endpoint must be authorized and reachable. Reject unsupported
dynamic discovery, UDP, inbound callbacks and protocols requiring delegated
laptop identities until separately designed and tested.

## Keep one configuration

Read the same `DT_HOME/config.json`, `.env`, scripts, notes, views, plugins,
passports and caches on the laptop. Port [config.js](../lib/config.js) with
golden cases for legacy layouts, nested defaults, environment ordering, CLI
overrides, paths, disabled tools and hot reload. Validate a whole candidate,
retain the last good revision, pin it to admitted work and recheck revocations
immediately. A new install without worker settings remains local. Keep existing
`runnerUrl` targets on their current protocol until explicitly migrated.

The following proposed fragment extends an existing team configuration.
All example hosts and addresses are placeholders. `execution`, `worker` and
`routes` here require the new implementation. Do not copy this into today's
deployment. The new target validator accepts exactly one of a paired worker
or a legacy runner for a live target, preserving all other
[reviewed target checks](../lib/test-targets.js).

```json
{
  "execution": {
    "workers": {
      "lab": {
        "transport": "openssh",
        "hostAlias": "dt-lab",
        "identity": "lab-worker",
        "maxBuilds": 2,
        "memoryMiB": 12288
      }
    },
    "routes": {
      "orders-read": {
        "worker": "lab",
        "environment": "dev",
        "dependency": "orders",
        "host": "orders.dev.example",
        "port": 443,
        "allowedAddresses": ["192.0.2.18/32"],
        "ttlSeconds": 300
      }
    }
  },
  "tests": {
    "targets": {
      "lab-offline": {
        "reviewed": true, "kind": "local", "worker": "lab", "routes": []
      },
      "lab-orders": {
        "reviewed": true, "kind": "live-dev", "allowLive": true,
        "worker": "lab", "environment": "dev", "effects": "read-only",
        "deployment": {"service": "orders", "revision": "reviewed-sha"},
        "dependencies": [
          {"id": "orders", "kind": "https", "environment": "dev", "access": "read-only"}
        ],
        "routes": ["orders-read"],
        "env": {"ORDERS_URL": "https://orders.dev.example"}
      }
    }
  }
}
```

Here `local` identifies the dependency type. Placement is separately reported
as remote. Bind routes only to reviewed live dependencies with matching
environment, owner policy and worker. Reject a route on an offline target.
Require the VPN health check, authenticated peer, valid ACLs and service-side
access controls before enabling a live target. A deployment revision is a
declaration until independently observed. Never fall back to a laptop build.

The worker stores pairing material, local capacity ceilings and a private
journal. Send the minimum resolved job manifest and any explicitly approved
short-lived secrets over the authenticated channel. Never copy the whole home,
`.env`, keychain, Docker socket or repository credentials between machines.
Preflight Compose-only hostnames such as `testdb`, `browser` and `semantic`,
container paths and host-specific trust stores. Report their required mappings
without editing the old configuration or weakening certificate checks.

## Parallel execution contract

Build a Cargo workspace with two binaries, `dt` and `dt-worker`. Package the
unprivileged gateway and lease relay as separate process roles. Keep worker
types out of the public MCP schema. Suggested internal boundaries follow.

| Component | Responsibility |
| --- | --- |
| `dt-protocol`, `dt-config` | Serde versioned envelopes, validated manifests, config compatibility, identities, error taxonomy and capability negotiation |
| `dt-server`, `dt-tools` | Axum HTTP and [official Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk/blob/main/crates/rmcp/README.md), shared registry, roles, schemas, presentation and plugin adapters |
| `dt-scheduler`, `dt-state` | Dependency graph, fairness, reservations, cancellation, local SQLite transactions, result files, durable event cursors and OpenTelemetry |
| `dt-worker`, `dt-artifacts` | Host admission, verified deltas, isolated checkouts, typed build profiles, reports and worker-local caches |
| `dt-runtime`, `dt-network` | Docker lifecycle, database leases, probes, route policy, paired connections, relay and expiry |
| Domain modules | Connectors, catalog/indexing, code analysis, workflows, task state and web APIs, delivered in the checklist order |

### Admit work by resource

* Compile composite operations into a dependency graph. Each node declares
  inputs, effects, CPU, peak memory, disk, network budget, required capabilities,
  affinity, exclusive resources, deadline and cancellation policy. Reject cycles.
  Only explicit dependencies and conflicts serialize ready nodes. Keep ordered
  script steps ordered. A model's independent read calls may overlap.
* Schedule fairly across principals then stories. Reserve interactive capacity for
  discovery, status and cancellation. Bound queue count, bytes and time. Reject
  impossible jobs immediately. Age large jobs to prevent starvation. Respect
  `server.networkBudgets` and the existing per-system and environment rate limits.
  Encrypted streams need their own connection and byte budgets. Use a protocol
  adapter when per-request enforcement is required.
* Use [Tokio](https://docs.rs/tokio/latest/tokio/) for I/O, a bounded Rayon pool
  for parsing and indexing, and isolated processes or containers for builds,
  plugins and Joern. Reserve all resources for one runnable step together. The
  worker independently caps admission against actual capacity, including JVM
  heaps, Gradle workers, test forks and dependency containers. Release permits
  before waiting for child work. Keep live lease memory charged until cleanup.
* Example schedule for a new service run, after reserving capacity and pinning
  the inputs, is `(sync → compile) || clone PG || prepare Kafka || prepare ES`.
  Join only the dependencies a service needs, then start it and probe readiness.
  Parallelize independent assertions, sort results by declared step and preserve
  timestamps. Cancel dependents on failure and drain all started branches.
* Keep one writer per mutable workspace and lease generation. Run comparisons
  in two private snapshots. Share immutable blobs within an authorization scope.
  Join equivalent reads only with the same scope, arguments, source, config and
  target revision. Use explicit idempotency keys for effects.

### Remote work without shared paths

1. Pair and negotiate wire version, platform, resources, images, JDKs, helper
   versions and allowed operations. Define `dt.worker/v1` separately from the
   existing [tool adapter envelope](adapter-contracts.md). Use authenticated
   HTTPS with streaming events and independently bounded chunk transfers.
2. Freeze commit plus dirty, deleted and required untracked files. Make a
   manifest of relative paths, modes, sizes and digests. Exclude secrets, build
   outputs and Git credentials. Reject escaping links, absolute paths and
   ambiguous case or Unicode collisions. Fail visibly on missing LFS objects,
   submodules or required excluded inputs. Transfer missing blobs only and
   verify before atomic materialization. A worker sees a workspace ID.
3. Keep a worker-local checkout per compatible workspace and trust boundary.
   Key incremental state by toolchain, wrapper, dependency inputs and platform.
   Invalidate changed and deleted files. Seed [read-only Gradle dependencies](https://docs.gradle.org/current/userguide/dependency_caching.html)
   separately from private writable caches. Constrain daemon memory and idle
   time. Ensure selected tests actually run and distinguish cached compilation.
4. Commit a run ID, attempt, generation, manifest digest, expiry and cancellation
   intent locally **before** dispatch. The worker persists acceptance before any
   side effect. Support reserve, stage, start, events-after-cursor, inspect,
   artifact read, cancel, renew and release. A repeated key with different
   inputs is a conflict. Reject stale generations. Never expose raw `/exec`
   or the Docker API as MCP tools.
5. Stream sequenced, redacted progress, bounded logs and resource samples.
   Reserve control bandwidth separately from bulk uploads. Spool within quotas
   while disconnected. Store JUnit XML, coverage, diagnostics and attachments
   by digest, translate paths, validate reports and publish one terminal result.
   Missing, stale, empty or skip-only test reports cannot pass. Return patches
   as explicit artifacts with base revisions for review.
6. On disconnect, a client stops observing a durable job. A cancelled foreground
   call propagates to its children. A worker may finish offline work within its
   lease. Live routes close on lost heartbeat. On wake or restart, compare both
   journals by run, generation and event sequence. Reattach or collect evidence.
   If a start acknowledgement was lost, inspect before doing anything else.
   Surface unknown outcomes and block conflicting writes until reconciled.
7. For cancellation, persist intent, fence new steps, revoke grants, terminate
   process trees, roll back owned resources, then acknowledge cleanup. If the
   worker is unreachable, show cancellation pending through reconnection or
   verified expiry. Use local WAL databases on each host. Keep scheduling
   commits separate from [asynchronous telemetry writes](operational-metadata.md).

## Disposable environments as MCP tools

Keep [the current tool names](../lib/tools-service-environments.js). A short
path through a run should look like this.

| Caller action | Worker guarantee |
| --- | --- |
| `service_env_plan` → `service_env_save` | Validate a versioned definition, workspace revisions, cost, TTL, connectivity, missing images and cleanup plan. Plan is side-effect free. |
| `service_env_start` with `definition` and `idempotency_key` | Journal ownership before allocation. Reserve memory and disk, create a private bridge, claim clean resources once and return the same lease on retry. |
| `service_env_status`, `service_env_logs`, `service_env_bindings` | Show worker, generation, readiness, expiry, masking and endpoints specific to application, observer and browser. Preserve explicit principal-owned cross-chat resume. |
| `test_run`, `service_env_request`, `service_debug` | Pin execution to the owning worker. Probe the actual protocol, retain evidence, keep JDWP private and separate green tests from independent effect checks. |
| `service_env_control` | Renew, reset, restart or stop with generation checks. Remove only matching resources. Keep evidence and retry failed cleanup. |

**Add a reviewed container catalog** to the existing definition format via v2.
Support dependency-only leases, one-shot jobs and sidecars. Let
`service_env_plan` list templates such as `redis-cache` with named parameters,
image digest, health probe, resource limits, fixed ports, allowed consumers and
cleanup rules. A model can select a template and TTL. Only an operator may
register images, entry points or mounts. Reject arbitrary Compose YAML, host
networking, privileged mode, host paths and Docker socket requests. Preserve v1
Spring and Node definitions. Add an explicit owned lease reference to
`test_run` with binding names. Keep `fixture_runtime` and live targets mutually
exclusive. Reject wrong worker, owner, expired lease or stale generation.

Move scratch PostgreSQL templates, clone roles, fixture seeding and probes
onto the worker. Use private clones and exclusive single-use Kafka/ES slots.
Check SQL, Kafka produce/consume and ES indexing/search from the actual client
network. Label containers, volumes and networks with owner reference, run,
generation and expiry. Reconcile from labels plus journal at startup and on a
timer, including after laptop loss. Stop applications before dropping databases.
Quarantine ownership mismatches. While the worker is down, cleanup waits for
recovery unless an independent host janitor is installed.

### Projects using Testcontainers

[Docker daemon access is privileged](https://docs.docker.com/engine/security/).
Keep ordinary builds socket-free. For projects that create sibling containers,
use a dedicated disposable VM or separate trusted Docker host, never WebUI's
daemon. Verify same-path mounts, published ports, cleanup helper and each
sibling's network independently. A JVM's relay settings do not automatically
apply to its siblings. Start with offline Testcontainers. Enable live access
only after proving isolation for the whole worker boundary. Prefer dt-managed
dependencies for the first VPN-enabled Gradle test.

## Delivery gates

The [CSV checklist](research/rust-executor-parity.csv) covers **368 built-in tools
in 29 groups and 43 views** discovered with [release-inventory.js](../dev/release-inventory.js)
at `525b331` in an isolated configuration. The inventory flags two tools with
explicit result schemas and finds no literal test-file reference for 53 tools.
A reference count measures name matches, not executed coverage. Capture missing
result contracts and fixtures before using the Node version as an oracle.

| Phase | Deliverable | Exit evidence |
| --- | --- | --- |
| 0 · Measure and split UI | Baseline current Compose. Keep Node as coordinator. Run the existing WebUI image on the PC with authenticated access to a restricted gateway. Disable unused laptop profiles. | Pinned WebUI connects, discovers tools, opens results and handles laptop sleep. Compare laptop resource use before and after. No work volume crosses hosts. |
| 1 · Native core, 22 tools | Establish Cargo workspace, release CI, config compatibility, registry, scheduler, job store, MCP and OpenAPI. Start with `find`, `job_get`, `job_cancel` and `result_read`. | Both OS builds read a copy of the same home. Replay discovery, auth, invalid input, scoped cancellation, fairness and restart tests. Demonstrate two independent jobs overlap while a conflicting write waits or fails. |
| 2 · Build offload, 19 tools | Land the Linux worker, delta sync, Gradle and Maven execution, Node test profile, results, workspace editing and coverage. Use one fixed scratch service for the first offline run. | From WebUI edit one file, run a test remotely, cancel a second, restart the laptop and retrieve the first result. Verify JDK and Docker workloads stayed on the PC. Then prove the single HTTPS route with a synthetic VPN-only endpoint. |
| 3 · Environments, 70 tools | Move templates, fixtures, service environments, comparisons and scenario execution. Add v2 template catalog and route grants. | Run two isolated branches, verify effects independently, expire one while disconnected, restart the worker and confirm cleanup. Pass the separate Testcontainers matrix before enabling that profile. |
| 4 · Data and analysis, 139 tools | Port the 63 connector tools and 76 analysis tools. Keep VPN queries on the laptop, move approved CPU-heavy work to the PC, publish revisioned indexes atomically. | Differential tests cover read-only SQL, timeouts, offsets, precision, search ranking, source identity, API effects and incomplete evidence. No slow refresh blocks interactive queries. |
| 5 · Workflows and UI, 118 tools and 43 views | Port task/continuation state, scripts, browser and API workflows, admin routes, streaming commands and presentation services. Reuse browser assets. | Rehearse interrupted jobs, same-principal resume, cross-user denial, HTML sandbox, embeds and CLI compatibility. Every checklist row has passing evidence. |
| 6 · Cutover | Remove the Node coordinator and runner dependency. Publish native packages, worker image and split deployment bundle. | Restore and rollback drill passes on both OS families. Run the full native acceptance matrix against a clean installation and an upgraded home. |

### First implementation PRs

Start by capturing the same workload and tool
transcripts in a disposable home. Next add the split WebUI profile, SSH preflight
and a synthetic private HTTPS service with no corporate data. Then add the Rust
config reader and a single authenticated MCP `find` call. In parallel with the
registry port, implement one typed worker operation for the
[Gradle fixture](../test/fixtures/multi-containers/README.md), beginning with a
socket-free test variant. Freeze the worker wire format after testing lost
acknowledgements, cancellation and reconnection.

### Compatibility and rollback

* Generate a fresh baseline with `node dev/release-inventory.js work/inventory.json`.
  Join tools by group and name and views by name. Add new entries as the Node
  branch evolves. Track `planned → contract → native → verified` and record
  source-matched CI evidence in the last column. Include custom tools, installed
  plugins and scripts from a sanitized deployment in a separate site matrix.
* Inventory public CLI commands, HTTP routes, WebSocket events, contracts,
  profiles, admin actions, storage versions and environment variables
  separately. Capture success, denial, partial, truncation, error and cancellation
  cases. Compare observable results after normalizing volatile IDs and clocks.
  Retain exact large numbers, offsets, ordering, redaction and ownership.
* Use [dt.tool/v1](composable-architecture.md) to switch one operation at a
  time. Initially Node can route selected operations to Rust. After the core
  handover, a private Node adapter may serve remaining groups. Give each store
  one writer, prohibit routing loops and route nested calls through the same
  admission policy. Shadow only safe reads. Exercise mutations once against
  disposable copies. Never retry a failed write through another implementation.
* The final executor, scheduler, servers, built-in orchestration and worker are
  Rust. JS scripts still need a compatible runtime. Run trusted Node plugins
  via an explicit optional adapter and preserve QuickJS behavior with conformance
  tests. External JVMs, Joern, Chromium and web frontend code remain specialized
  dependencies. No implicit Node prerequisite for the native core.
* Before switching, drain jobs, reconcile active leases, stop the old writer,
  back up the home and take a consistent SQLite snapshot. Import into a new
  versioned directory with a dry-run report. Preserve the old directory and
  image. Validate counts, ownership and result digests. For rollback, freeze
  dispatch, fence or drain the worker, export new changes, restore the matching
  snapshot and reconcile later writes before reopening. Never run two writers
  against one home or silently discard post-cutover changes.

### Native distribution

Extend the [release workflow](../.github/workflows/release.yml) from phase 1.
Pin the Rust toolchain, lockfile, actions and image digests. Build and test on
the target OS. Publish preview artifacts separately until parity passes.

| Target | Package and checks |
| --- | --- |
| Windows x64 MSVC first, ARM64 after native verification | Portable ZIP and MSI. Sign executable and installer with [timestamped Authenticode](https://learn.microsoft.com/en-us/windows/win32/seccrypto/time-stamping-authenticode-signatures). Check [OpenSSH availability](https://learn.microsoft.com/windows-server/administration/openssh/openssh_overview), Job Object cancellation, file locks, Unicode, long paths, system CA and user-session VPN access. |
| macOS Apple silicon and Intel | Build both targets. Ship signed binaries and a signed PKG with hardened runtime, [Apple notarization and stapling](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). Verify Gatekeeper, Keychain, sleep/wake and VPN DNS on each architecture. |
| PC worker on Linux x86-64 first | Host binary and service unit, separate unprivileged gateway, pinned OCI images for relays and job profiles, PC Compose bundle. Verify ARM64 images and JDK compatibility before adding that target. |

Run in the logged-in user session by default so VPN and credential access match
the operator. Provide optional per-user startup, clean stop, upgrade and
uninstall that preserves `DT_HOME`. Include web assets, example configuration,
licenses, checksums, SBOM, provenance and a coordinator/worker compatibility
matrix. Require signing credentials in protected release jobs only. Test version
skew and reject unsupported pairs before dispatch.

### How to decide whether it helped

Compare four runs on the same laptop, PC, network, commits and inputs. Use
current Compose, Node with WebUI moved, Rust with local execution, then Rust
with PC execution. Record enabled profiles, CPU, RAM, VPN RTT, bandwidth,
cache state and versions. Use three cold trials and at least 20 warm trials,
with one and two concurrent builds plus interactive calls. Capture laptop
**whole-system** memory and swap including the Docker VM, coordinator RSS and
CPU, worker high-water memory, queue delay, first progress, transferred bytes,
cache hits, Gradle/test time, total time and failures. Separate remote-only
compute gains from transfer and tunnel cost.

Ratify these provisional performance and reliability gates after phase 0.

* Reduce peak laptop memory attributable to the stack by at least 50% in
  split mode. Keep a warm cached `find` under 250 ms p95 on the laptop during
  two builds. Compare against identical baseline queries and report misses.
* Improve warm two-build throughput by at least 1.5× over serial execution on
  a worker sized for both. Keep the one-edit end-to-end median at or below
  the original laptop median. Report cold starts and large-repository sync
  independently. Revisit placement if transfer dominates.
* Test denial of undeclared destinations, stale identities, DNS drift,
  direct network escape, unauthorized secrets and conflicting leases. Simulate
  SSH loss, VPN loss while SSH survives, laptop sleep, worker restart, disk
  exhaustion, slow consumers and lost start replies. Require zero duplicate
  effects, leaked credentials or foreign resources removed.
* Verify cancellation reaches a connected worker within five seconds and that
  expired test resources disappear within two healthy janitor intervals or
  report a visible cleanup failure. Block release on unexplained leftovers.
  Run the [live service matrix](service-environments.md#demo-and-verification-boundaries)
  and [native fixture checks](test-execution-targets.md) on dedicated hosts.
  Keep skipped checks explicit. A simulator cannot certify real VPN behavior.
