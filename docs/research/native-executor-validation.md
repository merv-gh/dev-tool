# Native executor preview verification

Local run on 29 December 2026 against the working tree based on `525b331`.
Use the [pairing guide](../native-executor.md) for prerequisites and the
[delivery gates](../rust-executor.md#delivery-gates) for remaining work.
These observations cover the preview with the Node compatibility server.

## Two hosts

The coordinator ran on Intel macOS with Node 24.22.0 and Rust 1.100.1.
The worker ran on a disposable x86-64 Alpine 3.23.8 VM with 3 vCPUs,
5 GiB RAM, Docker Engine 29.5.2, a private SSH key and no shared folders.
The VM ran Open WebUI v0.12.4-slim, Gradle 8.14 with JDK 21, Node 22,
PostgreSQL 16 and a socat relay. The inputs were synthetic.

| Check | Observation |
| --- | --- |
| `node native/paired-smoke.cjs` | Restarted the Mac coordinator during a Linux container test. Recovered one dispatch with queued, running and finished events, plus a verified report. Cancelled a second build and checked the first digest again. |
| Connected cancellation | Two observations took 1,582 ms and 556 ms from cancellation request to confirmed cleanup. No job containers or job networks remained. These are individual observations, not a latency guarantee. |
| `./executor webui-smoke` | The WebUI backend discovered 12 scoped tools, created a workspace and passed one Node test against disposable PostgreSQL. |
| `./executor webui-smoke gradle` | Two successful JUnit runs each exchanged a PostgreSQL SSLRequest and returned a different execution ID. The second uploaded zero files and reported one cached compilation task. The client retrieved both receipts from the laptop. |

## Job recovery and configuration

* The Mac coordinator restarted while a Node test ran on a separate Linux
  VM. The original MCP job ID returned the recovered passing verdict and
  the same run ID. A second job stopped via `job_cancel` with confirmed cleanup.
* The local smoke test removed the disposable worker and Node job stores.
  The original job ID still returned a verified test summary. A different
  story and a revoked target grant were denied.
* `node --test native/connect.test.cjs` checked independent dev, UAT and QA
  values, conflicting files, rejected credentials and preservation of the
  source configuration.
* PowerShell 7.5.4 on Intel macOS ran `executor.ps1 build -Builder pc`
  over SSH. Docker Buildx on Linux produced both Windows x64 PE binaries
  with Rust 1.100.1 and MinGW. The DLL import lists contained no external
  MinGW runtimes. With Cargo and Docker absent from the laptop PATH, the
  launcher reused the cached pair. `node --test native/windows-build.test.cjs`
  checked the build archive, SSH options, invalid binaries, input changes
  and cache corruption. The native workflow includes a Windows runtime smoke
  test for the Linux-built pair. A Windows run is still unverified locally.

## Remote execution controls

* With a checkout based on `6568767`, the Intel Mac coordinator and a
  separate Alpine Linux VM (3 vCPUs, 3.5 GiB RAM, Docker 29.5.2) ran
  `native/paired-smoke.cjs`. The two test attempts survived separate
  coordinator restarts. The first test connected to a disposable PostgreSQL
  instance and returned its original verified receipt. On the second attempt,
  `execution_get` returned the original run and parent, `execution_cancel`
  requested a stop, and `execution_list` contained one cancelled entry for
  that job. Confirmation took 1,612 ms in this run. The first report digest
  was unchanged. History contained exactly two attempts. Docker showed no
  remaining containers and only its default networks.
* `native/smoke.cjs` checked MCP and Admin lookups after removing the
  temporary Node and worker stores, denied another story and a different
  WebUI user in the same story, and hid stale records after a target grant
  was removed. It exercised three independent stop requests through
  `job_cancel`, `execution_cancel` and the Admin execution endpoint.
* The Rust journal tests upgraded a v3 job, rejected an unsupported page
  size, filtered foreign owners and retired workers, included older pinned
  records once, and preserved a pending cancellation across a restart.
  The sample WebUI credential did not gain new grants.

## Retained results

* `node native/catalog-parity.cjs` and its `--local` variant each compared
  58 retained reads with the existing Node implementation, plus 23 invalid
  or unauthorized reads. The server process rejected JavaScript reads of
  fixture result files. The oracle ran separately. Cases covered UTF-8 byte
  boundaries, pointer escapes, numerical precision, projected columns,
  suggested filter corrections, linked views, source coverage, owner and
  story isolation, and rejection of altered or expired records.
* A 128,000-row test selected 64,000 rows and returned the expected sum of
  256,000. Replacing the final numeric field with a string failed on row
  127,999. The reader retained the original row count and did not publish
  a partial calculation.
* A second two-host check used Open WebUI v0.12.5-slim on Linux with
  the worker from `a98a70c`. The updated Mac coordinator served the saved
  cases from one Node and two Gradle tests via `result_read`. WebUI checked
  the count against the original verdict and verified the source view.
  The second Gradle run had zero uploads and one cached compilation task.
* The local MCP smoke test read the saved test view across a restart and
  denied the same call from another story. The regular Node suite ran
  separately without the native launcher.

## Separate checks

* The Linux-only fixture in [the native workflow](../../.github/workflows/native.yml)
  runs both ends of a test SSH connection on the disposable Linux host. The Node
  and Gradle clients reached the synthetic HTTPS endpoint through the relay.
  The service checked TLS hostname, source IP and request path. A mismatched
  address pin failed before another request reached the service. No real VPN
  or private dependency was contacted.
* The recovery test in [coordinator.rs](../../native/src/coordinator.rs)
  corrupted the second of two parts. The request indices were 0, 1, 1 across
  restart. After the worker stopped, the coordinator served the original bytes
  with the requested event cursor. A wrong scope and corrupted local part
  were rejected.
* The packaged Mac test with Gradle 9.2.0 and JUnit 4.13.2 verified compilation
  reuse and distinct executions. An intentional one-file edit uploaded one
  blob and produced one failing test.
* `./executor bench` used 20,000 synthetic text lines and 30 measured MCP
  lookups per condition. In one Mac package run the p95 was 13.35 ms
  at idle and 11.86 ms during two local Node builds. The small difference is
  within the scope of one sample. This does not measure workstation memory
  savings, paired throughput or a speedup over Compose.
* `cargo test --locked --manifest-path native/Cargo.toml` passed 36 tests.
  The Node suite passed 1,685 tests with 80 skipped. Both catalog startup
  modes passed 52 comparisons and four rejection checks each.
* Inspected 320 files per archive and verified checksums. Ran the extracted
  Mac and Linux smoke tests. Windows x64 was cross-compiled using GNU tools.
  Windows runtime, MSVC CI, Apple silicon runtime, signing and notarization
  remain unverified. Only the WebUI backend client was exercised. Interactive
  browser chat, real model responses and corporate VPN behavior need their
  own tests.

## Paired model provider and VPN disconnect checks

Follow-up on the preview based on `d08fd99` with 39 passing Rust tests and
six passing pairing and Windows build tests. The Node suite passed 1,685
tests with 80 skipped. Each of the three archives contained 322 files,
verified against the source tree and release binaries.

* The running WebUI container discovered a synthetic model and streamed a
  reply over a separate SSH connection. The test kept the existing laptop
  forwards in place. The PC change recreated only WebUI and retained the
  existing Ollama connection. The SSH fixture also checked ordinary chat
  responses, bounded credential permissions and header isolation.
* On a disposable Linux VM, an HTTPS fixture verified the TLS hostname and
  source address on a dedicated dummy interface. A mismatched address was
  rejected. The test checked route usage and confirmed that taking the
  interface down closed an open HTTPS stream. The same run exercised
  PostgreSQL and cancellation after coordinator recovery.
* These tests used no private model service or corporate network. Model
  discovery on the actual VPN and Windows adapter behavior remain unverified.

## Worker resource admission and paired tool grants

The follow-up based on `895ef9b` passed 44 Rust tests. A Linux VM with
three CPUs and two worker slots ran two 2000 milli-CPU Docker builds.
One waited 4400 ms in the worker queue, the other started immediately.
Afterward the probe showed all slots, memory and CPU available again.
The run also verified the PostgreSQL and HTTPS relay reservations, SSH
recovery and interface loss. The local MCP test recovered queue information
after restarting the coordinator. These checks cover configured limits and
do not establish measured memory savings.

A disposable paired home verified that following the enabled registry
lets the WebUI token discover and describe `pg_query`. A disabled tool,
an administrator action and a second environment stayed unavailable. The
test restored the original starter list and rejected changes to a custom
list. PowerShell on macOS exercised the flags with a fixture executable.

## Network namespace, DNS and TCP checks

On a disposable Linux VM the worker launched a build with only a loopback
interface. A separate network namespace hosted two authorized addresses
and an unauthorized neighbor. The test exercised two DNS names from the
laptop hosts file, two TCP ports, direct IP access and negative checks for
both DNS and direct connections outside the approved CIDR. The TCP servers
checked the source address. A real Gradle JUnit test contacted a private
hostname using an ordinary Java socket. The same run exercised the separate
named HTTPS route, the PostgreSQL protocol, coordinator restart, cancellation
and interface loss. No labeled test containers or networks remained.

The SSH fixture ran with the static Linux worker and Docker Engine. The
test used a virtual Ethernet pair and synthetic services. It does not
verify corporate network policy, Windows VPN driver behavior, Java
credentials or reachability of a particular private repository.

## PostgreSQL checkpoints, Gradle repositories and environment selection

The Linux Docker and SSH fixture created a reference with SQL, cloned it,
deleted rows in the clone and verified that the original still held its data.
It updated the original with inserts, checked rollback after an invalid import,
rejected a stale revision, imported a custom PostgreSQL archive and verified
its contents in another run. A second workspace could see no references.
Worker journal tests covered cancellation, failed processes, expiry and restart.

Gradle resolved a test artifact from a Maven repository available only in the
fixture's laptop network. The server required credentials and the expected
source address. The password came from a variable in the selected environment,
the URL from a Gradle file and the username from a process variable. The test
checked that a separate password stayed out of Gradle and the credential
stayed out of the MCP result. Docker inspection of the running build contained
no fixture password. This exercised synthetic credentials and a private test
server. A corporate Nexus instance and its certificate chain were not used.

The pairing tests used a generated user token to check Kafka's MCP environment
schema and route calls to a stub client with explicit and default environments.
An ungranted environment was rejected before the client was called.

## Executor routing for paired builds

A generated WebUI pairing selected `lab-executor` from the saved configuration
on a new `test_run` with no target. The target list omitted the unavailable
host runner. The same isolated Docker client reached an additional service
through laptop DNS and TCP that the pinned profile had refused. An
authenticated Gradle artifact download and a JUnit TCP call both used the
new default. The older pinned policy continued to reject out-of-range DNS
and direct addresses. A 65 MiB download over Docker and SSH passed the old
cutoff. A Rust transfer test also verified the unchanged upload cap.

The Windows executables were built in Docker. PowerShell on macOS verified
that the launcher linked a source path containing spaces, retained the target
on restart and rejected mixed routing options. The launcher check used a
stand-in executable. A Windows VPN and a corporate Nexus server still require
a live test from the paired laptop.

## Worker dependency leases

The Linux Docker fixture submitted v2 PostgreSQL and Redis definitions over
MCP and SSH. It started both concurrently and checked that a retried key
returned the same run. A second owner could not load its status. A Node build
wrote a Redis key, and a separate observer confirmed the effect. The fixture
created one PostgreSQL row and verified the worker's count. The same container
identities and data survived a worker restart. Reset discarded the Redis
key and invalidated the previous generation.

The test stopped the PostgreSQL lease while a build was attached. A decoy
network with a matching public run label forced cleanup to wait. After the
fixture removed the decoy, the worker finished cleanup and retained the
observation. The laptop coordinator then stopped for the remaining lifetime
of a 60-second Redis renewal. On reconnect the lease had expired. The test
found no remaining lease containers or networks. This covers the two reviewed
dependency templates, with one active consumer per lease.

## Semantic indexing and long TLA+ paths

A temporary OpenSSH pairing on Linux ran the Rust coordinator and worker
against a separate Joern container with no network. The MCP fixture created
a Java workspace, indexed it, reused its generation, checked that a second
story saw no analyses, searched a method and generated a TLA+ path from
that entry. It then added a JavaScript file and found its indexed function.
Inspection of the synthetic worker directory found no `gradle.properties`.
The semantic protocol and JavaScript tool implementation still run in Node.
The Rust bridge restricts the HTTP operations and streams the bodies.

Run `native/ssh-smoke.cjs` in an isolated test installation with
`DT_TEST_SEMANTIC_SOCKET_HOME` pointing to the fixture's directory containing
`token` and `socket/joern.sock`. Never reuse a production data directory
for this test. Without the variable it checks the unavailable worker result.

The declared-path tests cover 2,048 steps, a 10,000-character code step,
a model above 256 KiB, immutable batch append, foreign owners and size
errors. A Chromium run loaded 2,048 effects, moved the scrubber to the end
and checked the last exported action. No corporate source or credentials
were used for these tests.

## Paired builds and workspace recovery

In an isolated Linux VM, the SSH fixture fetched a JDBC driver from an
authenticated synthetic Maven repository reachable only through the laptop
network namespace. The same Gradle run reached a private TCP service and
updated an isolated PostgreSQL row from 41 to 42. A new clone saw 42. The
database had no external network. The worker removed the temporary jobs
and networks. This did not contact a production Nexus or corporate VPN.

The WebUI regression tests use a temporary home, real Git workspaces and a
fixture worker response. They cover default routing, permission checks,
wrapper aliases, switching workspaces, task execution and stale settings.
The separate Gradle smoke test uses a real Rust coordinator and a trusted
local test worker through MCP, with a real JUnit class when the fixture
jars are present. It checks that the terminal run completes before the next
edit, and that changing the paired configuration requires a restart.
