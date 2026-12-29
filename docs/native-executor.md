# Native executor preview

Use the laptop for MCP, the existing configuration and access to private services.
Run builds and optional Open WebUI on a Linux PC or Linux VM with Docker Engine.
The Rust coordinator runs on the laptop, alongside the packaged Node server.
The server still implements the existing tool registry, identity checks, rich views,
catalog publication and web UI. Rust handles catalog reads, worker dispatch,
remote job recovery, retained result reads and parsing of verified Node and
JUnit reports. The [migration checklist](research/rust-executor-parity.csv)
tracks the remaining port. The [design](rust-executor.md) describes the longer-term
architecture. This preview supports one paired worker per coordinator.

## Run tests from Open WebUI

For an **existing Windows pairing**, stop the old laptop process with Ctrl+C.
In the executor Git checkout, update and start the laptop again.

```powershell
git pull --ff-only
.\executor.ps1
```

If Windows has neither Cargo nor Docker and you have never selected the
paired PC as the trusted builder, use `.\executor.ps1 connect -Builder pc`
once. That choice is remembered for this SSH configuration. The PC runs
Docker for the Windows build. The launcher sends build sources, without
your home folder. A first pairing needs the PC's SSH address once. See
[the setup instructions below](#windows-from-git-with-an-existing-config).

To start with a specific existing folder use
`.\executor.ps1 -SourceHome 'C:\private\old-dt'`. With a matching
pairing it reconnects. Without a pairing it starts that home's server.
To use the original local installation explicitly, use
`.\executor.ps1 up -SourceHome 'C:\private\old-dt'` or
`./executor up /path/to/home`. For remote use on macOS, supply the
paired home with its SSH configuration as described below.

In a new WebUI chat, resume your checkout and use **one call**.

```json
{"name":"test_run","arguments":{"workspace":"YOUR_WORKSPACE_ID"}}
```

Omit `tests` for the whole suite, or add `"tests":["OrderTest#createsOrder"]`.
Poll a running job with `{"job":"RETURNED_JOB_ID"}`. The worker runs the
project's Gradle, Maven or Node tests. The PC does not collect changed-line
coverage or replay JVM behavior. Task publication still requires its usual
evidence. A cached client requesting fast compilation gets a project build.
A cached client requesting coverage gets an explicit unavailable result.

**A target is a saved choice of machine, network and optional services.**
You can omit it. `test_targets({})` shows `defaultTarget`, your account, role,
allowed environments, build tools and whether the laptop settings are current.
The `env` argument selects catalog data. It never grants network access.

| Target | What runs on the PC |
| --- | --- |
| `lab-executor` | Tests with DNS and IPv4 TCP through the laptop, including Nexus. Available after the operator enables laptop routing. |
| `lab-vpn` | Tests limited to the configured private VPN ranges and interface. |
| `lab-offline` | Tests without external downloads. A new pairing starts here until networking is authorized. |
| `lab-pg` | Offline tests with an isolated PostgreSQL database. |

If `configuration.current` is false, restart the laptop as above. Editing
pairing settings while the coordinator is running invalidates its old routes.
For a worker check, call `test_targets` with `{"probe":"lab-executor","profile":"gradle"}`,
substituting your default. This checks setup and image readiness. A real build
is needed to verify repository access.

**Who has permission?** The account identifies the caller. The role limits
what that account can do. These settings are independent of Open WebUI's own
admin role. The connection name `lab-ui` belongs to the executor. Pairing
creates it under `server.accessTokens` in
`%LOCALAPPDATA%\dev-tool\paired\config.json`. You do not need a login
named `lab-ui` or any extra entry in your original home. A custom
`-PairedHome` changes the location of that connection file.

| Caller | Permissions |
| --- | --- |
| Shared WebUI connection (`lab-ui`) | Runs as a user. A tool must be enabled in the original home and granted to the account. A fresh pairing has the starter list and first environment. The account can use only its approved worker targets. |
| Operator with an admin credential | Can administer shared configuration, plugins, sync and other global operations. Explicit environment, tool and worker restrictions still apply. Keep this credential out of chat. |
| Model connection (`lab-model`) | Lists models and forwards completions. No tools. |
| PC worker | Accepts authenticated build requests from the laptop. Its credential is separate from the model and UI credentials. |

Changing the shared WebUI role to admin is unnecessary and is ignored by
the paired server. If a custom tools list blocks a command, `test_targets`
distinguishes a missing account grant from a disabled home tool. The original
`config.json`, `.env`, `envs/` and Gradle settings remain the source of
application settings. Pairing stores the machine trust and grants separately.

**The WebUI terminal accepts a small command set.** For example, use
`workspace_terminal` with
`{"workspace":"YOUR_WORKSPACE_ID","action":"run","command":"./gradlew test --tests OrderTest","allow_build":true}`.
`./mvnw test` and Windows wrapper names work too. These use the same test
job and require both tools. Arbitrary shell commands, extra tasks and a
Docker daemon are unavailable there. For Testcontainers, run the trusted
checkout in your own [terminal](#run-a-trusted-checkout-in-a-terminal).

## Launcher commands

| Where | Command | Result |
| --- | --- | --- |
| Fresh laptop installation, once | `./executor init dt-lab` or `.\executor.ps1 init dt-lab` | Generate separate laptop and PC credentials for an existing SSH alias |
| macOS or Linux laptop | `./executor up` | Start the coordinator, compatibility server and configured SSH forwards |
| Windows PowerShell | `.\executor.ps1` | Reuse the existing pairing, otherwise start the local server |
| Linux PC, foreground | `./executor worker` | Start the worker and optional Open WebUI |
| Linux PC, once per installation | `./executor install-worker` | Install, enable and start a per-user systemd unit calling the worker command |
| Linux PC with bundled WebUI and paired test laptop | `./executor webui-smoke` | Run a disposable PostgreSQL connectivity test through the WebUI backend |
| Same PC with the two Gradle fixture jars seeded | `./executor webui-smoke gradle` | Run JUnit twice via WebUI, verify fresh tests, compilation reuse and report recovery |
| Source checkout, local demonstration | `./executor smoke` or `.\executor.ps1 smoke` | Run an isolated temporary coordinator and trusted test worker, verify execution and remove test data |
| Local responsiveness check | `./executor bench` or `.\executor.ps1 bench` | Measure 30 cached MCP searches at idle and another 30 during two concurrent test jobs |

**After pairing, the laptop command is the daily entry point.** Keep the PC
service running. For installations without an `execution` section, the same
command starts the local server with Rust catalog reads and no tunnel. The existing
`./run.sh up -d` deployment is unchanged. Choose one server per writable
`DT_HOME`. To try the preview alongside an existing deployment, use a separate
home and a free `DT_PORT`.

## Run a trusted checkout in a terminal

Use this for ordinary Gradle or Maven builds, including Java Testcontainers.
Run the command **on the computer that should execute the project**. It uses
that computer's JDK, network and Docker access. A laptop build can use the
laptop VPN directly. A PC terminal build uses the PC's own routes. It does
not inherit an SSH worker's laptop route. Only run code you trust with your
user account and Docker access. No Cargo, SSH pairing or WebUI is required.

```powershell
.\executor.ps1 test -SourceHome 'C:\private\old-dt' -Project 'C:\src\orders' -Env dev
.\executor.ps1 test -Project 'C:\src\orders' -Env dev -BuildArgs 'test','--tests','example.OrdersTest'
```

```sh
DT_HOME="$HOME/dt-config" ./executor test /src/orders --env dev -- test --tests example.OrdersTest
```

The second Windows example assumes a linked home or an existing `DT_HOME`.
The command prefers the project's wrapper. Without one it uses the configured
build executable or PATH. Node 24 is recommended. Run Docker Desktop or
Docker Engine when tests create containers. Standard Docker and Testcontainers
variables, repository variables, `tests.env`, `tests.passEnv` and Gradle
properties come from the selected home and shell. The launcher filters other
home secrets. The build runs with normal filesystem access. Logs stream to
stderr, with a JSON summary on stdout and the project's exit code.

The launcher probes the engine's API range. When a newer engine rejects the
default of older docker-java clients, the launcher supplies a compatible
`api.version` for this process. An explicit Java setting or
`DOCKER_API_VERSION` wins. It never reconfigures Docker, disables Ryuk or
exposes the PC daemon to WebUI. The paired worker still reports
`testcontainers: false`. Use a terminal checkout or the original trusted
Compose runner for those projects.

## Set up the Linux PC from Git

Use a trusted x64 Linux account with Git, Docker Engine, Compose, Buildx,
curl, OpenSSL and a user systemd session. From a fresh checkout in
`~/dt-executor`, this single command prepares the worker, job images,
WebUI, optional Joern and the laptop model connection.

```sh
./executor install-worker --pull --semantic --models
```

Omit `--semantic` to skip Joern and `--models` to skip the provider setup.
On a fresh installation the launcher automatically creates separate private
credentials and pulls job images. Keep existing pairing files for upgrades.
The service installer restarts the worker, so update when idle.
A release uses the bundled worker. A Git checkout builds a static worker in
Docker and reuses it on service starts. The installer checks the running
worker for laptop routing support. This check grants no network access.
See [the comparison with Compose](research/native-executor-review.md).

## Windows from Git with an existing config

On Windows x64, install Git, Node.js 24 and OpenSSH Client. Use the built-in
`tar.exe`. With **`-Builder pc`** the trusted Linux PC builds both Windows
executables in Docker over SSH. Windows needs no Cargo, Visual Studio or
Docker Desktop. The PC needs Docker Buildx with a Linux builder, internet
access for the first build and permission to run Docker over SSH. Keep the
worker and laptop on compatible revisions. This example assumes the
Linux service is installed in `~/dt-executor`, including `.env.worker` and
`.env.webui`, with WebUI on loopback port 3000.

In PowerShell, replace the example account, address and local directory. Verify
the SSH fingerprint with the PC administrator on first use. Check that the
second SSH command succeeds using a default key or the Windows SSH agent.

```powershell
git clone --branch codex/rust-executor --single-branch https://github.com/merv-gh/dev-tool.git dt-native
Set-Location dt-native
ssh -o HostKeyAlgorithms=ssh-ed25519 user@pc.example hostname
ssh -o BatchMode=yes user@pc.example hostname
.\executor.ps1 connect -Builder pc -SourceHome 'C:\private\old-dt' -Pc user@pc.example
```

The launcher sends a tar archive of tracked Rust sources, the Cargo manifest
and lockfile, the Dockerfile and the required embedded scripts and examples.
It receives `dt.exe` and `dt-worker.exe` and runs the coordinator on Windows
so it can use the laptop's VPN interfaces. Use only a builder you trust
to supply executable code. The PC build runs before the configuration import.
To build separately use `.\executor.ps1 build -Builder pc -Pc user@pc.example`.

For local Docker Desktop in Linux container mode use `-Builder docker`.
With no builder specified the launcher uses a portable package if present,
then local Cargo if installed, otherwise the Docker build cache or local
Docker. Local Cargo builds need stable Rust for MSVC and the Visual Studio
C++ Build Tools with a Windows SDK. Both Docker modes share a cache under
`native\target\docker-win-*` keyed by build inputs. The launcher checks both
file digests before reuse. An unchanged Docker build needs no running builder.

The source directory contains `config.json` with an `envs` object and optionally
`.env`, `.env.personal`, `.env.browser` and per-environment files. It stays
untouched. The helper creates `%LOCALAPPDATA%\dev-tool\paired` and refuses
to overwrite an existing home. Keep this location private. For a different
location pass the same absolute `-PairedHome` each time. The import needs
ordinary SSH command access to read just the two pairing values. No source
configuration files go to the PC. A forwarding-only SSH account requires
the manual setup below.

For each environment, explicit `envFile` wins. For example, a dev entry can
specify `"envFile":"envs/dev.env"`. With no explicit mapping the importer
looks for exactly one of `envs/.env.dev`, `envs/dev.env`, `envs/dev/.env`
and `.env.dev`. More than one match requires an explicit mapping. For multiple
inputs per environment, use `"envFiles":["envs/common.env","envs/dev.env"]`
in the source instead. The linked home reads the files in order.
The last value wins. A shared root `.env` supplies defaults. Update the original
folder for application settings and credentials. Restart after changing paths
or adding environments. The paired folder holds SSH settings, generated
credentials, grants, worker targets and private runtime data. It has a separate
catalog. Use `.\executor.ps1 sync -Env dev` on the laptop to populate it
without granting administrative tools to WebUI. For a manually selected home
use `DT_HOME=/path/to/paired ./executor sync --env dev`.

For an older pairing, use `-SourceHome` once without `-Pc` to switch to
read-through settings. Reconcile any application settings you previously
edited in the paired copy with the original first. The link leaves the
original and older copies intact. The linked runtime ignores those old
application values. Legacy `envs.json` alone requires migration on a copy
first. Keep the paired home outside the original.

For subsequent starts use one command in the cloned folder.

```powershell
.\executor.ps1 connect
```

After an explicit `connect -Builder pc`, the launcher remembers the choice
for the same SSH configuration. It can rebuild on the paired PC after a Git
update. A changed SSH configuration requires renewed trust. Selecting a local
builder explicitly clears this preference.

Keep it running and open [Open WebUI](http://127.0.0.1:3000). Create the
initial administrator account on a fresh instance. Select a model and enable
the dt tools. The paired home grants the WebUI principal only the sample tools
and the first configured environment, subject to existing tool restrictions.
Review `server.accessTokens` locally before widening access. Only the offline
worker targets are added. No live VPN service is enabled by the importer.
Use separate homes, free ports and separate caches when retaining an older
Compose installation. The existing laptop should not run another tunnel to
the same worker while this one is active.

## Semantic indexing on the PC

From the Linux installation containing `.env.worker`, run
`./executor semantic` once after updating the worker. This builds the
Joern image from the shipped scripts and starts a persistent container.
For a fresh Linux installation use `./executor install-worker --pull --semantic`
to prepare the build images, Joern and the worker service together.

On the laptop, stop the old launcher and run the following from the updated
checkout when an older Compose installation already set a semantic endpoint.

```powershell
.\executor.ps1 connect -Builder pc -UsePcSemantic
```

This selects the paired Joern service. With the unmodified starter grant
it also adds semantic capabilities, indexing, search, trace, query and
`tla_path`. Custom tool lists remain unchanged.
Later starts need only `.\executor.ps1`. On macOS use
`node native/connect.cjs --pc-semantic "$DT_HOME"` before startup.
With that setting absent, the generated `lab-ui` user automatically uses the
PC when no semantic URL or token was configured. Set it to `false` to disable
the bridge. Other principals and standalone Compose keep their existing
configuration. Use `-UseStarterTools` alone to restore the initial 12 tools.

1. Call `semantic_capabilities` and check for `ready: true` and the paired SSH
   transport. This probes the worker. A configured endpoint alone does not
   prove the parser is running.
2. Call `semantic_index` with `{"repo":"work/<workspace id>","language":"java"}`.
   Use `js` for JavaScript or TypeScript. For an existing code index pass its
   exact repository key. Calling with no target lists retained analyses.
3. Poll with `{"job":"<job id>","waitMs":15000}`. Use `analyses[0].id` with
   `semantic_search` or `tla_path` in the same chat.

The paired bridge streams only the selected frontend’s source extensions
to the trusted PC. Code itself may contain sensitive information. The worker
keeps sources and graphs in `.dt-worker/semantic/data`. Full revision hashes,
repository annotations and retained search projections stay on the laptop.
The Joern container has no external network, Docker socket or published port.
It uses a private Unix socket, a separate local credential, a read-only root
and a temporary filesystem that supports JVM native libraries. The defaults
reserve a separate 10 GiB container limit and four CPUs. Size those alongside
the worker limits using `DT_SEMANTIC_CONTAINER_MEMORY`, `DT_SEMANTIC_CPUS` and
the parse, query and total memory settings in `native/compose.semantic.yml`.

## WebUI tools and private network access

The paired home has a separate `server.accessTokens` entry for `lab-ui`.
The starter list grants 12 tools, even with `tools.enable: ["all"]`.
The executor checks this list for discovery, direct calls and nested calls.
If you see “not available to this principal”, check this token in the
**paired** copy of `config.json`. For “unknown or disabled”, also check the
exact tool name, `tools.disable`, `DT_TOOLS` and any required plugin installation.

On a trusted WebUI installation, you can opt in to every enabled tool
available to a regular user. **Every user of that WebUI connection shares
the grant**, including enabled write operations and future tools. Stop
the old executor and run once from the Windows checkout.

```powershell
.\executor.ps1 connect -Builder pc -UseEnabledTools
```

The switch removes the starter token's `tools` field. It keeps the user
role, environment list, worker policy and model connection. It refuses to
overwrite a custom list. Use `-UseStarterTools` to restore the starter list.
Both choices persist. On macOS, use `node native/connect.cjs --webui-tools
"$DT_HOME" enabled` or `starter` before restarting. Refresh WebUI and start
a fresh chat to reload discovery. To grant just a few more tools, edit
the token's `tools` array directly instead.

### Choose environments per tool call

The importer reads every configured environment. The generated WebUI token
initially receives the first one. Tool access and environment access are
separate. To offer a selection on an existing pairing, stop the launcher
and run this once. Use names from `config.json`.

```powershell
.\executor.ps1 connect -Builder pc -WebUIEnvs 'local,dev' -UseEnabledTools
```

Use `-WebUIEnvs all` for all currently configured environments. The helper
saves the exact names. Adding another environment later requires updating
the selection. This changes access for **everyone using that WebUI connection**.
Omit `-UseEnabledTools` to preserve your existing tool grants. On macOS use
`node native/connect.cjs --webui-envs "$DT_HOME" 'local,dev'` before startup.

Refresh the WebUI tool list and start a new chat. For example, call
`kafka_last` with `{"env":"dev","topic":"orders","n":5}` or change
`env` to `local`. Omitting `env` selects the first granted environment
in configuration order. This does not change the model provider, the
environment of a reviewed build target, or the VPN address ranges.

| Caller | Where private access happens |
| --- | --- |
| WebUI MCP calls to built-in connectors, including PostgreSQL, Consul and Bitbucket | The executor on the laptop uses its own DNS, credentials and VPN. Check that the selected environment is allowed. |
| WebUI's paired OpenAI connection | The laptop contacts `LLM_BASE_URL` using its normal OS routing. |
| Gradle, Maven or Node running in a worker build | Offline by default. Use [the laptop network](#use-the-laptop-network-for-a-build) for private DNS and TCP, or grant [one private HTTPS service](#enable-one-private-service). |
| Other PC containers, image pulls and browser processes | No automatic VPN forwarding. A service running on the PC needs its own approved connection or a laptop-side adapter. |

## OpenAI-compatible provider on the laptop VPN

The PC's `host.docker.internal` reaches the PC. To use a model service that
only the laptop can reach, leave its API base and key on the laptop. For a
paired installation, place `LLM_BASE_URL=https://inference.internal.example/v1`
and, if required, `LLM_API_KEY` in the paired home's `.env` or `.env.personal`.
The helper imports these files once. Windows environment variables also work
when the files have no matching entry. Use the complete API base including any
deployment prefix. Omit the final `/models` or `/chat/completions`.

1. On a PC with the WebUI stack running, run `./executor model-provider`
   once from the installation directory. This uses OpenSSL to create a
   separate pairing token and recreates only WebUI when the configuration
   changes. It preserves Ollama and refuses to replace an existing OpenAI
   connection. The managed WebUI reads provider settings from the environment
   at startup. [Admin changes last until the next restart](https://docs.openwebui.com/reference/env-configuration/#enable_persistent_config).
2. With the VPN connected, stop the old laptop executor and run
   `.\executor.ps1 connect -Builder pc -UseLaptopModels`. If the variables
   live in a per-environment file, append `-ModelEnv dev` with its configured
   name. This selects only that file's provider URL and key. For macOS with
   an SSH config containing the paired `dt-lab` alias, run
   `node native/model-setup.cjs "$DT_HOME"` with an optional environment
   name, then `./executor up`. The setup reads the model pairing token via
   SSH from `~/dt-executor/.env.webui`. A forwarding-only SSH account needs
   the operator to provision this token separately.
3. Refresh [WebUI](http://127.0.0.1:3000). The server-side OpenAI connection
   uses `http://dt-gateway:8443/model/v1`. No direct browser connection or
   upstream key in WebUI is required. Later launches can omit the model flags.

The executor exposes only model discovery and chat completions for this
credential. It discovers model IDs from the laptop's `GET /models` and caches
them for 60 seconds. A configured `llm.pairedProvider.models` array can
restrict the list to explicit IDs without discovery. Only authorized models
can receive `POST /chat/completions`, including streaming replies. The
laptop sends the provider key, with no WebUI authorization, cookies or
identity headers. This connection is shared by the WebUI installation.
Grant it only to an approved PC and users. Prompts and outputs pass through
both hosts. The provider follows the laptop's own DNS and routing policy.
It is independent of the per-test network grants below.

For discovery errors, check the VPN, the API base, the provider key and the
certificate chain on the laptop. With this option the Windows launcher uses
Node's system CA support unless `NODE_USE_SYSTEM_CA` is set explicitly.
Keep TLS verification enabled. A provider with an internal CA may need an
approved PEM bundle in `NODE_EXTRA_CA_CERTS` before startup.

## Catalog reads

The native launcher handles `find`, `catalog_search` and `catalog_usage` on
the laptop. It reads the existing `catalog.sqlite` in a read-only transaction,
or streams `catalog.txt` for pre-index caches. It honors `DT_CACHE_DIR`. The
Node registry still enforces the principal's environment and tool permissions,
supplies browser and site annotations, and gives manually configured backends
priority. The private adapter accepts `dt.tool/v1` on a temporary loopback
port with a per-process token. It is never forwarded to the worker.

Existing generation IDs and page cursors work in either implementation.
Native readers use at most four blocking tasks and retain the configured
story admission queue. The coordinator stops long reads after 28 seconds.
Legacy scans reject individual lines above 1 MiB and limit buffered matches
to 16 MiB. Keep environment cache directories and index files at their
configured locations without symlinks. Use the existing Compose launch
command to return to the JS implementation. No catalog conversion is needed.

## Read a saved test result

Keep the `view` returned by `test_run`. Call `result_read` in the same story
to inspect a saved run without contacting the worker. Use that URL or its
last path segment for `id`. For example, count failed cases with this call.

```json
{
  "name": "result_read",
  "arguments": {
    "id": "TEST_VIEW_ID",
    "path": "/cases",
    "where": {"status": "failed"},
    "aggregate": "count"
  }
}
```

The count covers all matching retained cases. `retainedComplete` concerns
the stored value. `sourceComplete` concerns the upstream source and remains
false unless completeness can be proven. To page through case details, omit
`where` and `aggregate`, keep the same ID and path, and pass each
`nextCursor` as `cursor`. Join the UTF-8 text pieces before parsing JSON.
A build recovered from the worker journal may have no saved UI view. Use
`job_get` or `test_run` with `remote_run` for that evidence.

Both native startup modes run retained reads on the laptop, with two slots
separate from catalog reads and builds. They honor `DT_CACHE_DIR` and use the
existing result files under `results/`. Keep the files and directory free of
symlinks. Scope checks include the WebUI user when present. Root pages of
saved tool responses read a bounded file range. For regular row results,
Rust keeps the input bytes and decodes one row at a time for filtering,
projection or aggregation. Requested output still takes memory. Other pointers
and full views can require loading the entire record. An exceptional legacy
record, such as a view beyond the native size or nesting limits or containing
an unpaired UTF-16 surrogate, uses the compatibility reader. Explicit backends
still take priority. Failed authentication and transport errors stop the call.

## Prerequisites and pairing

Use Node 22.5+ (24 recommended), Git and OpenSSH on the laptop. For a source
checkout, use the Windows Docker builder above or install current stable Rust
with Cargo on each machine that compiles locally. The scripts
build both binaries from the lockfile. The committed `dist/` contains the Node
server. Source developers changing JS should run `npm ci --ignore-scripts` and
`npm run build`. The [native workflow](../.github/workflows/native.yml) builds
unsigned preview archives for Windows x64, macOS Apple silicon and Intel, and
Linux x64. Extract the matching package on each machine to skip Cargo.

1. Choose an approved PC that can receive source, outputs and the permitted
   live data. The Linux account needs Docker access. Treat that account and the
   PC administrator as trusted. Keep the two machines' configuration folders
   separate. Use the same release on both.
2. On the laptop create an SSH host alias such as `dt-lab` with a dedicated
   identity and a verified host key. Confirm the VPN permits this connection.
   The client requires batch login and strict host-key checking. It never accepts
   a new key interactively. Use `DT_SSH_CONFIG` for an alternate OpenSSH file.
   Avoid additional forwards on this alias. Restrict SSH forwarding to the
   following loopback listeners and disable shell, agent and X11 access for a
   forwarding-only account.

   | Listener | Destination | What crosses the connection |
   | --- | --- | --- |
   | PC 14000 | Laptop 4001 | Bearer-authenticated MCP, tool API and OpenAPI |
   | Laptop 14100 | PC 4101 | Authenticated worker protocol |
   | PC 14200 | Laptop 4201 | Expiring, run-specific route capabilities |

   Keep `GatewayPorts no` on the server. Use `PermitOpen 127.0.0.1:4101`
   and `PermitListen 127.0.0.1:14000 127.0.0.1:14200`. Pairing requires a
   reachable SSH server. The preview does not install an overlay or change VPN
   routes. Portainer may manage the PC independently.
3. **For a fresh, private installation**, run the `init` command from the
   table, replacing `dt-lab` with your verified SSH alias. Use a user-only
   directory, especially on Windows where files inherit directory permissions.
   The command writes `config.json` and `.env` in the existing `DT_HOME`
   directory (defaulting to the installation directory). It generates distinct
   credentials without contacting the PC. Only offline targets are configured.
   Transfer just `pc-setup/.env.worker` and optionally `pc-setup/.env.webui`
   securely to the root of the Linux installation. Keep the filenames and set
   mode 0600. Set model settings in the PC's `.env.webui` if needed. Remove
   the transfer copies after verifying pairing. Continue with steps 5 and 7.
   Existing configuration files, legacy environment files or a previous
   `pc-setup` directory block initialization.

   **For an existing home**, leave your configuration in place.
   Generate **separate** random values with `./executor token` or
   `.\executor.ps1 token`. Distribute the worker token to the worker and
   coordinator, the UI token to WebUI and the laptop's access token list, and
   a separate WebUI secret key to WebUI only. Store them in private files with
   restrictive permissions. No token belongs in Git or a tool argument.
4. On the PC copy [worker.env.example](../native/worker.env.example) to
   `.env.worker` in the installation directory. For chat, also copy
   [webui.env.example](../native/webui.env.example) to `.env.webui` and set
   model settings. Fill in the tokens. Use hex tokens for the WebUI JSON
   configuration. Omit `.env.webui` if you run your own clients.
5. On the PC, run the command below to preload the job images and
   install the service. Omit `--pull` to use only preloaded images. For
   reproducible deployments, set reviewed image digests in the worker
   settings. Test jobs never pull images.

   ```sh
   ./executor install-worker --pull
   ```

   Use a simple installation path without spaces for the systemd installer.
   The user service runs while the user's manager is active. For machines
   with an existing user service that allows the exact remote startup command,
   `execution.workers.lab.startWorker: true` asks SSH to run
   `systemctl --user start dt-worker.service` before connecting. Leave this
   off for forwarding-only accounts. No SSH command installs the worker.
6. On the laptop merge [the example](../native/config.example.json) into the
   existing `DT_HOME/config.json`. Preserve current environments, tokens,
   tool settings and targets. Add the [laptop variables](../native/laptop.env.example)
   to `DT_HOME/.env`. Use literal worker and route metadata in JSON. The Node
   layer resolves the usual `${VAR}` references in credentials and tool settings.
   Rust reads worker credentials from the environment or the laptop file.
   Restart the coordinator after changing pairing or route configuration.
7. Run the laptop command from the table. The private gateway is
   `http://127.0.0.1:4001/mcp`. Admin and the compatibility UI remain on the
   laptop's `DT_PORT` (default 4000). The gateway only accepts backend calls
   with bearer authentication and no browser Origin. WebUI on the PC uses
   `http://dt-gateway:8443/mcp` over a private Docker bridge through a Unix
   socket. Open [WebUI](http://127.0.0.1:3000) **on the PC**. Complete WebUI
   account setup and select the dt tools. An existing host client can use
   `http://127.0.0.1:14000/mcp` with its approved credential. No externally
   published worker, MCP, relay, database or Docker port is needed.

## Run and recover tests

In split mode access uses the team policy. One WebUI bearer token corresponds to
one principal. Separate users require separate credentials. Give each token a
narrow tool and environment list. Include its principal in the target's
`principals` array. Use the same `X-DT-Story` or WebUI chat when reconnecting.
The sample grants creation and inspection of local workspaces. Grant
`workspace_open` only if this principal should also fetch configured repos.
Non-admin callers in this preview must explicitly choose a reviewed worker
target for `test_run`. The source `env` field never selects a live route.

Try these successive tool calls from the same chat. Start with a preflight.
Choose `node`, `gradle` or `maven` for the build image. This checks SSH,
worker authentication, the Docker images needed for that profile, and any
configured interface and DNS pins. It does not send files, start containers
or connect to dependencies. A missing image can also mean the Docker daemon
is unavailable. Check the PC before submitting a build.

```json
{"name":"test_targets","arguments":{"probe":"lab-pg","profile":"node"}}
```

Once `probe.ready` is true, create the workspace. Replace the workspace ID
in the test call with the one from the creation response.

```json
{"name":"workspace_create","arguments":{"name":"first-run"}}
```

```json
{
  "name":"test_run",
  "arguments":{
    "workspace":"WORKSPACE_ID",
    "target":"lab-pg",
    "files":[{
      "path":"check.test.cjs",
      "expected_revision":null,
      "content":"require('node:test')('postgres reachable',async()=>{const s=require('node:net').connect(5432,'postgres');await require('node:events').once(s,'connect');s.end()})"
    }]
  }
}
```

A successful TCP probe confirms reachability only. For a Gradle workspace use
`test_run` with `{"workspace":"WORKSPACE_ID","target":"lab-offline","tests":["OrderTest"]}`.
Omit `tests` for the whole suite. Remote Node projects need explicit or
discoverable test files and already available dependencies. A new workspace
is materialized from verified file digests every time. The worker keeps
private build caches by principal, story, workspace and target. The returned
`execution.host` includes the run ID, manifest digest, Git HEAD when available
(`sourceRevision`), file count and number of uploaded blobs. Dirty files can
change the build without changing HEAD. Use the manifest to identify the exact
dispatch. A verified `reportBundle` includes the SHA-256 digest, byte length
and part count. The digest covers the ordered UTF-8 reports, each prefixed
with its length as a four-byte big-endian integer. It excludes status events.

* Keep the `job` from `test_run`. Call `job_get` or `test_run` with
  `{"job":"JOB_ID"}` to poll, or `job_cancel` with the same argument to stop
  the attempt. A workspace is optional for polling with `test_run`. If supplied
  it must match. These calls also work after a laptop restart for remote
  jobs registered by this version. Use the same principal, story and WebUI
  identity. The workspace must still exist and the target must remain allowed.
  Reconnect using the original ID. Starting another test creates another run.
* Use `execution_list` to find recent local executions and remote job
  attempts together. For a known job, pass `{"id":"job:JOB_ID"}` to
  `execution_get` or `execution_cancel`. The ID is also available as
  `executionId` in `job_get`. The Admin Runtime and Jobs pages use the same
  coordinator records. Access to remote executions requires the `test_run`
  grant. The sample WebUI credential continues to use `job_get` and
  `job_cancel`. Grant the three execution tools separately if needed.
* Execution metadata comes from the laptop journal. Listing jobs reads no
  report files and works during a worker outage. A `done` execution means
  the attempt ended and its report arrived. Use `job_get` to verify the
  report and see which tests passed. `remote.cancelPending` and
  `remote.cleanupPending` track unconfirmed cancellation and cleanup.
  The `stopped` count refers only to local processes. Remote cancellation
  uses the original run ID and manifest and is retried on reconnect.
* During an outage, `job_get` shows the last observed worker state under
  `remote`. A pending cancellation stays `cancelling` until the coordinator
  learns the outcome. A completed job can contain a failing test. Check
  `result.outcome` for `job_get` or `outcome` for `test_run`.
  With no matching Node result, Rust rebuilds a compact summary from verified
  evidence and sets `recovered: true` on that summary. It preserves the
  original target and source manifest digests. A changed target definition
  sets `remote.targetChanged`. Recovery does not recreate a saved UI view,
  modify files or update the current checkout's test history.
* To inspect raw reports or a run from a previous version, call `test_run` with
  `{"workspace":"WORKSPACE_ID","target":"lab-offline","remote_run":"RUN_ID"}`.
  The response includes ordered state transitions in `events`. Pass
  `"remote_after":2` to see changes after sequence 2, or reuse `nextAfter`
  from the preceding response. Each event has a sequence, state and Unix time
  in seconds. Use `"remote_cancel":true` on a separate call to cancel.
  The run ID also appears in the job log and on the laptop under
  `cache/native-runs/`. Inspection never
  re-executes a build or credits a changed checkout with an earlier verdict.
* To recover a run ID or its linked job ID after a restart, call `test_run` with
  `{"workspace":"WORKSPACE_ID","target":"lab-pg","remote_history":true}`.
  Use the original target, workspace, principal and story. This reads the latest
  50 attempts from the laptop, including during an outage. The coordinator keeps
  metadata, observed events and verified evidence in
  `cache/native-runs/coordinator.sqlite`. Keep both machines' data directories
  private. They contain potentially sensitive source, output and test data.
  On Unix the coordinator restricts its dedicated `cache/native-runs` directory
  to the owner, including on upgrade. On Windows use a private user directory.
  Back up the journals with the servers stopped. Each attempt has a generation
  number. Both machines need a matching build with `generationFence` and
  `reportParts`. Upgrade both together after draining outstanding jobs.
* `reportState` is `receiving` while the laptop collects the finished run in
  parts of at most 256 KiB. Transfers resume from verified parts after restart.
  The coordinator checks every part and the whole bundle before marking it
  `ready`. A ready run can be read with `remote_run` even with the PC offline,
  using the same scope and permissions. Its `reportBundle.source` will be
  `coordinator`. A ready bundle can be empty, including for a cancelled job.
  Judge test success by the parsed outcome. Earlier inline receipts can still
  be read from the PC and have no `reportState`. Keep both local journals,
  including their WAL files, on local disks. Rollback to an older preview
  requires its matching pre-upgrade backup.
* `unknown` means the coordinator has no confirmation of delivery. It checks
  the original run ID without submitting a duplicate. If a cancellation returns
  `cancelling`, the laptop recorded the request and immediately revoked its
  route grants. Check `cancelPending` and inspect the run after reconnection
  for the actual outcome. The worker might have finished in the meantime.
  The coordinator retries pending cancellations across restarts. A disconnected
  worker can continue a build to its deadline. Active private connections end
  when their tunnel or grant closes. The SSH supervisor reconnects automatically.
  Worker restart fences incomplete runs as interrupted, retains terminal reports
  and tries to clean up containers bearing the exact run label. Cleanup
  failures retry every 30 seconds. A second job using the same build cache
  is refused until the first finishes and its resources are removed. Check
  `cleanupPending` before assuming cleanup succeeded.
* The worker tracks private receipts, reports, blobs and caches in
  `.dt-worker/`. The SQLite journal `worker.sqlite` commits acceptance before
  execution and records cancellation requests, state changes, report checksums
  and cleanup. Store it on a local disk with WAL support. The first startup
  imports any earlier preview receipts in `runs/` in one transaction. It keeps
  the old files unchanged. Older worker binaries cannot read new receipts.
  Drain jobs and stop the worker before backing up the whole directory or
  changing worker versions. Retained
  reports and caches currently need operator-managed retention. The workspace
  limit is 20,000 files, 16 MiB per file, 256 MiB total, with an 8 MiB report
  limit. The source set comes from Git's tracked and non-ignored untracked
  files. The worker verifies every blob in a staging directory and renames the
  directory into place only after all checks pass. Symlinks, submodules, missing
  Git LFS content, unresolved Git conflicts, Windows device names and paths
  that collide under Unicode normalization or case folding are rejected. Common secrets,
  `.env*`, `gradle.properties`, Git metadata and build outputs are excluded.
  Review the remaining source for embedded secrets before pairing.
* Build admission uses `tools.buildConcurrency`, `execution.workers.lab.maxBuilds`
  and `DT_WORKER_BUILDS`. Start at two. Use separate workspaces for
  parallel runs. A checkout has one writer. No project gets the Docker socket.
  The coordinator and worker take turns across principals and then stories.
  Each queue allows 32 outstanding requests with a 64 MiB combined size
  limit on scheduling inputs. After eight later requests pass a waiting
  build, new admissions wait for it to fit. Cancellation and inspection
  do not need a build slot.
* A Linux worker reserves a whole build together with its dependencies.
  Docker limits match the reservations. A build uses 3072 MiB and 2000
  milli-CPUs, PostgreSQL adds 512 MiB and 500 milli-CPUs, and each relay
  adds 48 MiB and 125 milli-CPUs. Pending cleanup keeps the reservation
  across restarts. Lower the combined ceilings with `DT_WORKER_MEMORY_MIB`
  and `DT_WORKER_CPU_MILLIS` in the PC's `.env.worker` to leave space for
  WebUI, Ollama or other services. By default the worker counts available
  CPUs and physical memory less 10% (between 256 and 1024 MiB reserved).
  These limits do not track real-time use by other PC applications.
* With matching builds, `test_targets` reports `probe.admission` with
  requested, free and total capacity. A temporarily busy worker queues work.
  A build above the total ceiling fails before source transfer. Check
  `remote.admission.queueMs` in `job_get` for the worker queue delay.
  Older workers still use slot limits and omit the reservation details.
* Gradle and Maven run offline by default. Seed a reviewed read-only Gradle
  dependency directory containing `modules-2` via `DT_GRADLE_SEED`. Wrappers
  also need a cached distribution. Set `useImageTool: true` on a target to
  invoke the preloaded tool version instead of the wrapper. Maven needs a
  populated `m2` under the relevant worker cache or approved repository access.
  The remote runner excludes local Gradle directories, Maven settings and
  arbitrary CLI flags. Trusted network builds can receive selected
  [Gradle repository settings](#nexus-and-gradle-repository-access).
* On an offline `kind: local` target, `gradleBuildCache: true` enables
  [Gradle's build cache](https://docs.gradle.org/current/userguide/build_cache.html)
  in the private worker Gradle home. Fresh examples enable it on both lab
  targets. The worker partitions outputs by platform, image ID, wrapper and
  build definitions. An [init script](../native/src/worker-cache.gradle)
  disables project remote caches and forces test tasks to run again.
  `execution.host.gradleCompileHits` counts compile tasks reporting
  `FROM-CACHE` in the retained output. The count can understate hits in long
  builds. Omit the option for incompatible wrappers. Live targets always
  run with the build cache disabled.

## Use Nexus and PostgreSQL in the same build

On a paired connection with laptop routing enabled, choose `lab-executor`
(or the pinned `lab-vpn`) and supply the existing `postgres` argument.
For example, after creating a workspace, call `test_run` with these arguments.

```json
{
  "workspace": "WORKSPACE_ID",
  "target": "lab-executor",
  "tests": ["example.OrdersTest"],
  "postgres": {"mode": "fresh", "seed_path": "fixtures/orders.sql"}
}
```

Omit `seed_path` for an empty database. Omit `postgres` entirely for an
ordinary network build with no extra containers. To check the combined
capacity, images and saved references first, call `test_targets` with
`{"probe":"lab-executor","profile":"gradle","workspace":"WORKSPACE_ID"}`.
Check `probe.ready`, `probe.networkPostgres` and the Gradle setting names.
The probe without a workspace checks a normal network job.

The WebUI user needs access to the selected network target and the reviewed
offline `lab-pg` target. Its `postgresModes` limit also applies here. The
worker checks that both services fit before launching them. Each network
build with PostgreSQL reserves 3,680 MiB and 2,750 milli-CPUs, including
the two relays. No new configuration flag or host port is required.

Gradle downloads and other external TCP connections still use the laptop.
PostgreSQL runs with Docker networking disabled. A private relay maps
`127.0.0.1:5432` inside the build to that job's PostgreSQL Unix socket.
Use the injected `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`,
`SPRING_DATASOURCE_PASSWORD` or `DATABASE_URL`. Existing projects that
always start their own Testcontainers need the terminal path or the legacy
runner. A managed database does not supply a Docker API.

Use the same target, environment and workspace to create and reuse a named
checkpoint. Network-enabled runs cannot open checkpoints saved offline or
under another environment. Only use data that the trusted build may send
over the selected routes. Reusable service leases stay offline.

## Prepare a PostgreSQL reference and choose how to run tests

Use `test_run` with `target: "lab-pg"`. The model can write an SQL seed and
load it in the same call. For example, these arguments create a reference
without running project tests.

```json
{
  "workspace": "WORKSPACE_ID",
  "target": "lab-pg",
  "postgres": {
    "mode": "persistent",
    "name": "orders",
    "revision": "new",
    "seed_path": "fixtures/orders.sql",
    "prepare_only": true
  },
  "files": [{
    "path": "fixtures/orders.sql",
    "expected_revision": null,
    "content": "CREATE TABLE orders(id integer PRIMARY KEY); INSERT INTO orders VALUES (42);"
  }]
}
```

For an existing custom-format `pg_dump -Fc` archive, place `fixtures/orders.dump`
in the owned workspace, set `seed_path` to that file and omit `files`. Use a
new name for a dump. The worker restores into the existing scratch database
`dt`, skipping ownership and ACLs. Plain SQL uses `psql` in a transaction.
Use files compatible with the worker's PostgreSQL version. Only use trusted
test inputs. SQL and dumps can execute code in the isolated container. The
normal workspace snapshot rules apply, including the 16 MiB per-file limit.
A seed is part of the checkout and worker source cache. Keep credentials,
production dumps and sensitive data out of both.

Preparation returns `database-prepared`, zero tests and a
`savedRevision` under `execution.host.postgres`. Pass the same workspace and
target to `test_run` with one of these `postgres` values.

| Choice | Behavior |
| --- | --- |
| `{"mode":"fresh"}` or omit `postgres` on `lab-pg` | Start empty. Discard all edits after this run. |
| `{"mode":"template","name":"orders"}` | Restore a private copy. Discard test changes. Missing or expired references fail. |
| `{"mode":"persistent","name":"orders"}` | Resume the saved state or start empty if absent. Replace the checkpoint after a successful process exit and cleanup. |

Use `revision` to pin the prior `savedRevision` for clones and updates.
Use `"new"` for create-only. To add rows, prepare again with a new SQL
file, the same name and the prior revision. Omit `seed_path` on normal runs
to avoid replaying inserts. Call `test_targets` with
`{"probe":"lab-pg","workspace":"WORKSPACE_ID","profile":"node"}` to see
`probe.databases` with names, revisions, sizes and Unix expiry times in seconds.
The operator can restrict `tests.targets.lab-pg.postgresModes` to
`["fresh"]` or a subset including `fresh`. All three are available by default.
Update both the worker and laptop before using the option.

Persistence covers the logical contents of database `dt`. The worker restores
them into a new private PostgreSQL container per run. It keeps no idle server,
host port, cluster roles or sessions. Each checkpoint is private to the user,
story, workspace and target. The worker journal stores up to 8 per scope,
128 total, up to 32 MiB compressed each. Retention defaults to 24 hours from
the last save. Set `ttl_ms` from 60000 to 604800000 on a persistent write.
Expiry removes the checkpoint on the worker's next sweep or startup. The
source files and test evidence follow their own retention policies.

## Keep a PostgreSQL or Redis environment running between tests

A v2 dependency lease keeps one container and a private bridge on the PC
until expiry or stop. Successive tests share its actual state, including
writes made before a failed test. Use a
[PostgreSQL reference](#prepare-a-postgresql-reference-and-choose-how-to-run-tests)
instead when each test needs an independent clone.

Use the same release on both hosts. `./executor install-worker --pull`
preloads the default images, including `redis:7-alpine`. Operators may
set `DT_REDIS_IMAGE` and `DT_PG_IMAGE` in the worker's `.env.worker`.
The worker pins the installed image ID when saving a definition. It never
pulls images for a tool call. Use an account with the relevant `service_env_*`
tools, `test_run` and access to both `lab-offline` and `lab-pg` on worker
`lab`. The basic WebUI starter list omits the environment tools.

1. Call `service_env_plan` with `{"version":2}` to list available templates,
   resource requirements, limits, probes and binding names. To preview
   one definition pass the `definition` object below without the revision.
2. Call `service_env_save` with these arguments. Change the template to
   `postgres` for a database. On update pass the previous `revision` in
   `expected_revision`. Existing runs retain their original image and definition.

```json
{
  "definition": {
    "version": 2,
    "worker": "lab",
    "name": "cart-tests",
    "template": "redis-cache",
    "ttl_ms": 1800000
  },
  "expected_revision": null
}
```

3. Call `service_env_start` with
   `{"definition":"native-def-cart-tests","idempotency_key":"branch-a-1"}`.
   Reuse the key to recover the same run after a lost response. Use a new
   key to start a separate instance. Check `service_env_status` with the
   returned `id` until `state` is `ready`. Pass `{"version":2}` alone to list
   your saved definitions and latest 50 runs across chats.
4. Call `service_env_bindings` with that run ID. Copy `target` and
   `service_lease` from the response into `test_run`, for example

```json
{
  "workspace": "WORKSPACE_ID",
  "target": "lab-offline",
  "tests": ["CartTest"],
  "service_lease": {
    "id": "RUN_ID",
    "generation": 1,
    "binding": "redis"
  }
}
```

The build reaches only the dependency bridge. Redis uses `redis:6379`
with `REDIS_URL` and Spring Data Redis host and port variables. PostgreSQL uses
`postgres:5432` with `DATABASE_URL` and the Spring datasource variables.
No host port is published. Only one consumer may use the lease at once.
A live target, VPN route, inline database or fixture cannot share this job.

5. To check effects independently, call `service_env_request` with
   `{"id":"RUN_ID","kind":"observe","expected_generation":1,"object":"cart"}`.
   It returns 0 or 1 for Redis key existence, or the row count of a PostgreSQL
   table in `public`. Names accept up to 63 ASCII letters, digits and underscores.
   Status retains the latest 32 observations. `service_env_logs` returns the
   last 64 lifecycle events. Raw database logs and credentials are excluded.
6. Call `service_env_control` with
   `{"id":"RUN_ID","action":"stop","expected_generation":1}` and poll status
   for `stopped`. Stop also cancels an active build. Use `renew` with `ttl_ms`
   between 60000 and 86400000 for a new expiry. Both `reset` and `restart`
   require an idle lease, discard its data and create a fresh generation.
   Read the new bindings before submitting another test.

Each owner can keep up to two active leases, the worker up to eight, subject to
available CPU and memory. The worker stores definitions, ownership, deadlines
and cleanup state in `.dt-worker/leases.sqlite`. Docker labels record the
original deadline of each generation. The journal tracks renewals. The worker
enforces expiry even while the laptop is offline. During worker downtime
cleanup waits for recovery. A restart verifies the original container, start
time, network, labels and health before resuming a ready lease. An interrupted
allocation is cleaned up. `cleanup_pending` retains capacity while Docker is
unavailable, another container is attached or ownership is ambiguous.
Review conflicting resources on the PC. The worker retries automatically.

## Use the laptop network for a build

### Follow the executor's network automatically

For a trusted paired WebUI, stop the Windows executor and run this in the
Git checkout. Use the original folder containing `config.json`, `envs` and
`gradle.properties`. Replace `dev` with the environment whose repository
variables the build should use. It must already be granted to WebUI.

```powershell
git pull --ff-only
.\executor.ps1 connect -Builder pc -ExecutorNetwork -VpnEnv dev -SourceHome 'C:\private\old-dt'
```

Omit `-SourceHome` if the original folder is already linked. The default
environment on first setup is the first granted one. Later starts need
only `.\executor.ps1 connect -Builder pc`. On macOS use
`node native/connect.cjs --executor-network "$DT_HOME" dev` before startup.

This creates a reviewed `lab-executor` target and saves it in
`tests.webuiTarget`. The same SSH relay carries DNS lookups and outbound
IPv4 TCP for the wrapper, Gradle or Maven, and the test process. The
executor uses its OS routing table, including split-tunnel VPN and public
routes. The build has no direct PC network interface. Access ends when
the grant expires, SSH disconnects or the job stops.

**Enable this only for trusted projects and WebUI users.** Submitted code
can reach internal and public TCP services and read forwarded repository
credentials. The OS may change routes when a VPN drops. If a given VPN
adapter must stay connected, use the pinned option below. Loopback and
laptop interface addresses, link-local, multicast, general UDP and IPv6
are excluded from the relay. The setting does not change networking for
Docker image pulls, unrelated containers, offline scratch databases or
service leases. To revoke it, stop the launcher, remove `tests.webuiTarget`,
`tests.targets.lab-executor` and `execution.routes.lab-executor` from the
paired configuration and restart.

In a fresh WebUI chat call `test_targets` with
`{"probe":"lab-executor","profile":"gradle"}`. Expect
`defaultTarget: "lab-executor"`, `probe.ready: true`, one checked route
and the expected Gradle setting names. Omit `target` on new `test_run`
calls to use that default. An explicit `lab-offline` or `lab-pg` stays
offline. A paired WebUI without a configured default uses `lab-offline`.
The local host runner is unavailable to that account and is omitted from
its list. A failed networked build never retries on a local runner.

### Pin a VPN adapter and private address ranges

Use this profile for trusted code that needs several internal APIs,
artifact mirrors or database endpoints. The laptop resolves DNS names and
opens TCP sockets on the configured VPN adapter. The application uses
its regular hostnames and ports. No per-service proxy configuration is
needed. Applications still need their own approved service credentials
and certificate trust. The worker receives no laptop login or VPN keys.

**Review which networks the PC may reach before enabling this profile.**
Anyone who can submit code to this target can reach every TCP port in those
networks, including by IP. Network access does not enforce read-only effects.
Use service-side permissions and private test environments. Leave shared or
untrusted projects on the offline targets. Use a single named HTTPS route
when the client should reach only one service.

1. Use the Linux x64 musl worker package on the PC. Prepare the small
   network helper image with `./executor network-image` once. The
   `./executor worker --pull` setup includes this step. This needs a local
   Linux Docker daemon with network namespaces and nftables support.
2. With the VPN connected, identify the Windows adapter name using
   `Get-NetIPConfiguration`. For a known adapter, list its assigned
   prefixes with `Get-NetRoute -InterfaceAlias 'Office VPN' -AddressFamily IPv4`.
   Select only approved private ranges. The following adapter and ranges
   are examples. Stop the previous executor first.

   ```powershell
   .\executor.ps1 connect -Builder pc -VpnInterface 'Office VPN' -VpnRanges '10.42.0.0/16,172.20.8.0/24'
   ```

   This adds the `lab-vpn` route and sets it as the WebUI default in the paired home. The
   default is the first granted environment. Use `-VpnEnv dev` to
   select an environment already granted to the token. On macOS use
   `node native/connect.cjs --laptop-network "$DT_HOME" utun8 '10.42.0.0/16' dev`
   and restart the executor. A conflicting target or route requires
   manual review. For a multihomed adapter set the approved IPv4
   `vpnSource` on the route in the paired config. To disable access,
   remove `tests.webuiTarget`, `tests.targets.lab-vpn` and `execution.routes.lab-vpn`
   and restart.
3. Call `test_targets` with `{"probe":"lab-vpn","profile":"gradle"}`.
   This checks permissions, image presence, worker capacity and the VPN
   socket binding. It does not attempt a live connection. Select
   `"target":"lab-vpn"` on `test_run` to allow network access, including
   Gradle or Maven downloads from approved private mirrors. Subsequent
   starts need only `.\executor.ps1 connect -Builder pc`.

The worker creates a private network namespace with no external interface.
A short-lived helper has `NET_ADMIN` only inside that namespace to install
local routing rules. It exits before the build starts. The application
and relay run without capabilities. DNS A queries go to the laptop.
Both returned addresses and direct TCP destinations must match the
configured IPv4 ranges. Addresses assigned to the laptop itself are
rejected. The broker pins outbound TCP sockets to the VPN. The local
relay accepts TCP before the remote connection is established, so check
the application response to verify reachability. Revoking the grant,
losing the VPN adapter or losing SSH cuts off access. No direct PC route
is used as a fallback.

Both network modes support 32 simultaneous requests per run, a one-hour
maximum grant, 512 MiB downloaded and 64 MiB uploaded per TCP stream.
The pinned mode excludes public Internet access.
Use preloaded images and caches for large public dependencies. The
generated policy accepts RFC 1918 IPv4 prefixes only. No listener is
exposed to other containers.

## Nexus and Gradle repository access

Use `lab-executor` or a pinned `lab-vpn` for trusted Gradle projects that need Nexus. The offline
targets cannot resolve new dependencies. The repository and any redirects
must be reachable through the configured laptop network. The build JVM must
trust the server certificate. The laptop’s system CA store does not
automatically become the container’s Java trust store.

New Windows pairings remember the original folder with `config.json` and
`envs`. For an **existing pairing**, stop the old launcher and run this
once in the updated Git checkout. Substitute the original folder. Omit
`-Pc` to keep the current pairing, credentials and VPN configuration.

```powershell
git pull --ff-only
.\executor.ps1 connect -Builder pc -SourceHome 'C:\private\old-dt'
```

Later starts use `.\executor.ps1 connect`. If the file already
lives beside the paired `config.json`, no relink is necessary. For other
platforms set `tests.gradleSourceHome` to the original folder or use the
active `DT_HOME`. In a paired setup the source paths are local to the
laptop. Restart after changing environment file mappings.

* Gradle resolves the first matching key in `tests.gradleProperties` (paths
  relative to the source home), the linked original home’s `gradle.properties`
  then the original home’s `.gradle/gradle.properties`, the configured Gradle
  user home, `GRADLE_USER_HOME` and finally the laptop user’s `.gradle` folder. Values like
  `nexusPassword=${NEXUS_PASSWORD}` use the target environment’s files in
  order, the shared `.env` and laptop variables. Changes to values in the
  original files take effect on the next build.
* The loader recognizes repository settings such as `nexusUrl`,
  `nexusUsername`, `nexusPassword`, `mavenUser`, `artifactory_password`,
  `ORG_GRADLE_PROJECT_nexusToken` and `NEXUS_USER`. The latter is a process
  variable. On `lab-executor`, common Nexus user, username, password, URL
  and token settings also populate their corresponding project properties
  or uppercase environment variables. Explicit values take precedence.
  Arbitrary project properties, JVM flags and unrelated environment
  variables stay on the laptop.
* Call `test_targets` with `{"probe":"lab-vpn","profile":"gradle"}`.
  Substitute `lab-executor` for automatic routing. Check
  `probe.gradleRepository.files` for detected file locations,
  `probe.gradleRepositorySupported` and the names in
  `probe.gradleRepository.properties` and `.variables`. This probe does
  not authenticate to Nexus. Use a project test to check downloads.
* The worker receives selected values over SSH and passes them through
  standard input to a private Gradle container. Its properties file and daemon
  logs live on tmpfs. The worker withholds live output for these builds and
  masks literal values in returned logs and reports. The PC, project,
  wrapper, plugins and tests can read the credentials. Use a read-only
  repository account and trusted code. Set the selected target’s `gradleRepository`
  to `false` to disable forwarding. Other network targets require explicit
  `gradleRepository: true` and `resolveDependencies: true`.

## Diagnose a lost SSH connection

Run `.\executor.ps1 doctor` in another PowerShell window while the
executor is running. It uses the paired SSH alias without creating new
forwards and tests the PC worker, WebUI and the reverse MCP port.
`MCP-HTTP-403` is the expected rejection of the unauthenticated test.
If SSH itself times out, check that the VPN permits a LAN connection to
the PC. A working PC with a failed reverse port can indicate a stopped
executor, a previous session holding the ports, or a stale connection
after a network change. Stop duplicate laptop executors. The coordinator
retries SSH every five seconds. Never disable host key verification.

## Enable one private service

The sample live target is disabled. Start with `lab-offline` or `lab-pg`.
Only enable live access on an approved network with a server-enforced read-only
identity. A TCP relay cannot enforce HTTP methods, SQL rights or the tenant on
a shared endpoint. Do not grant access to endpoints relying solely on source IP.

1. In `execution.routes.orders-read` set the actual HTTPS hostname, port,
   exact approved IPv4 addresses with `/32`, and the active laptop VPN
   interface name. Windows also accepts an adapter GUID. If that interface
   has multiple usable IPv4 addresses, set `vpnSource` to the intended one.
   The broker checks the operating system interface index, pins the socket
   and binds that source before connecting. All DNS answers must be allowed. Mixed IPv4/IPv6 responses
   are rejected. Match the worker, dependency ID and environment in the target.
   Verify the laptop routing and the worker firewall independently. The
   operator is responsible for selecting the approved VPN interface.
2. Set the deployment revision, application URL, principal and environment.
   Use an approved image with the required CA. The original host and TLS
   hostname reach the test JVM unchanged. Only reviewed `*_URL` settings without
   credentials, query strings or fragments may be bound. For approved artifact
   mirrors, `resolveDependencies: true` permits online Gradle/Maven resolution
   through the named routes. It never adds an internet gateway.
3. Set `reviewed` and `allowLive` to true only after reviewing the data and
   access policy. Restart the laptop command. Select `lab-orders` explicitly.
   The worker attaches a short-lived relay to the run's internal Docker network.
   Grants expire after at most one hour, are limited to eight concurrent
   connections per route and 64 MiB per direction per connection, and close on
   cancellation, detected VPN interface loss or changes to the laptop's
   `config.json` or `.env`. The broker rechecks the interface every second
   and pinned DNS during active streams every ten seconds. A failed check
   closes the grant. Restart after changing either file. Inspect
   `remote.routeUsage` in `job_get` or `routeUsage` in remote history for
   connection and byte totals, grant duration, closure reason and the first
   denial. Totals appear after the last socket closes. A crash may leave an
   interrupted entry with unknown totals. No payloads or addresses are stored
   in this summary.
4. Confirm failure with a missing interface and a disallowed hostname, then
   verify an authorized synthetic service before using real data. Inspect
   worker network rules for access to host services, metadata and DNS. Keep
   Docker Desktop, arbitrary untrusted builds and full VPN subnet routing outside
   this profile.

## Verification and rollback

The `bench` command creates a temporary 20,000-line text catalog. After five
warmups it checks the returned line on each lookup and prints median, p95 and
maximum elapsed milliseconds. Two Node test processes perform compression work
throughout the loaded sample. This measures local MCP responsiveness only.
Use a release build for timings. A source checkout builds in debug mode.
Compare actual laptop memory and Gradle throughput separately on the paired
machines as described in the [measurement plan](rust-executor.md#how-to-decide-whether-it-helped).

From source, run `cargo test --locked --manifest-path native/Cargo.toml` and
`./executor smoke`. The latter runs disposable trusted host processes without
Docker or live routes. With source dependencies installed, run
`node native/catalog-parity.cjs` and `node native/catalog-parity.cjs --local`
to compare native MCP results with the Node implementation using temporary
catalogs and both startup modes. Set `DT_GRADLE_SMOKE=1` with Gradle on PATH to include
a Gradle task writing a synthetic JUnit report. Supply paths to a local JUnit
4.13.2 jar in `DT_JUNIT_JAR` and Hamcrest 2.2 jar in `DT_HAMCREST_JAR` to
compile and execute an actual offline Java test instead. After `npm ci --ignore-scripts`
and a native build, `node native/ssh-smoke.cjs` uses OpenSSH with temporary
keys and a local test server. On Linux set `DT_TEST_NATIVE_DOCKER=1` to add
the disposable PostgreSQL and Node containers. Add `DT_TEST_NATIVE_DATABASES=1`
to exercise SQL seeds, custom dumps, template isolation and revision checks.
With PostgreSQL, Redis and Node images preloaded, set `DT_TEST_NATIVE_LEASES=1`
to check v2 bindings, restart, cancellation and cleanup with the laptop offline.
CI also runs
`DT_TEST_NATIVE_HTTPS=1` on a disposable Linux host with a dummy interface
and test DNS entry. The Node and Gradle JUnit clients validate the synthetic
certificate. The service checks the TLS hostname and source address. A separate
negative test rejects a mismatched address pin. The tests use fixed loopback
ports, so stop the preview before running them.

For two-host validation, start a disposable Linux worker with the matching
release and preloaded images. Stop any running preview on the test laptop.
In its environment supply `DT_PAIR_ALIAS` and `DT_WORKER_TOKEN` for the worker,
then run `node native/paired-smoke.cjs`. The test uses a temporary laptop
home, starts a PostgreSQL connectivity test, restarts its own coordinator
mid-build, and checks one run ID, ordered events and cleanup. It then restarts
during a second test, cancels the recovered execution, reports the time to
cleanup and checks the first
report again. The worker retains the test receipts and cache. Use an isolated
worker for this check.

To check the WebUI connection separately, start the paired preview normally
with a test home, the sample `lab-pg` target and the PC's `.env.webui`.
Run `./executor webui-smoke` on the PC. This uses the bundled WebUI Python
MCP client and configured bearer token to discover tools, create a workspace
in a new story and run a test in a container. It leaves the workspace and
report for inspection. No model or private service is involved. Browser chat
and your company's VPN policy need separate verification.

For the Gradle version use `./executor webui-smoke gradle` with
`gradleBuildCache: true` on `lab-pg` and `DT_GRADLE_SEED` pointing to a
reviewed worker directory. Its `modules-2/files-2.1` must include exactly one
`junit/junit/4.13.2/*/junit-4.13.2.jar` and one
`org.hamcrest/hamcrest/2.2/*/hamcrest-2.2.jar`. The test verifies both
checksums, sends a PostgreSQL SSLRequest in each run, checks for two distinct
JUnit execution IDs, and requires a cache hit and no uploads on the second run.

This is an incremental port. The current native worker supports test builds
with per-run PostgreSQL and reusable PostgreSQL or Redis dependencies. It cannot run socket-based
Testcontainers jobs, native fixture leases, coverage helpers, behavior replay
or the full service supervisor remotely. Keep using the existing Compose
deployment for those capabilities. The broker uses SSH and per-run capabilities
with separate application credentials. Mutual TLS, native storage migration,
automatic cache reclamation and signed installers are still planned.

The coordinator upgrades its private SQLite journal to version 4 on startup.
Older native binaries cannot open the upgraded journal. To retain an older
native installation, stop it and back up the entire laptop home, including
its cache, before upgrading. Keep that copy private.

To roll back to Compose, drain active jobs, stop all v2 leases and confirm cleanup before stopping the coordinator. Stop the worker with
`systemctl --user stop dt-worker.service`. If used, stop the PC WebUI project
from its installation directory with
`DT_WORKER_HOME="$PWD/.dt-worker" DT_WORKER_USER="$(id -u):$(id -g)" docker compose --env-file .env.webui -f native/compose.pc.yml down`.
Return to the original home and use `./run.sh up -d`. The preview never
migrates or rewrites the original config. Keep its saved reports for review.
