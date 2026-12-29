# Executor comparison and release decision

**Keep the native executor in preview.** The current ledger records 3 native,
20 contract and 345 planned tool entries. The compatibility server still
implements most tools. Matching inventory counts cannot demonstrate parity.
An independent review and a second pass through the launcher, worker and
application found the following differences.

| Risk | Compose | Paired preview | Decision and evidence |
| --- | --- | --- | --- |
| High, project code on the laptop | Automatic Java checks can use a runner or the local host | Imported homes omitted the example's compile guard. Opening and writing workspaces could run build logic outside the selected target. | Fixed for all non-admin native requests, including existing homes. [Regression](../../test/native-runner.test.js) stops before the checkout is touched. Operator terminal builds are explicit. |
| High, unexpected permissions | Compose injects the tool overrides found in the home | A synthetic home with `DT_TOOLS=all,-workspace_write` lost the exclusion. Selecting all tools could restore write access. | Fixed in [config](../../lib/config.js). The linked home supplies the tool policy. Explicit process overrides still take priority. Selecting all enabled tools includes future tools. |
| High, worker lacks routing | Runner uses its host network | The Linux Git command built a host debug binary. The isolated relay needs a static musl worker. Enabling an already active unit could leave the old binary running. | [Installer](../../executor) builds the x64 worker through Docker, restarts the unit and probes routing support. Verified with a fresh Git build and an authenticated worker in a networkless test container. |
| High, Testcontainers | The optional runner receives the Docker socket | Ordinary remote builds have no daemon. Giving a build WebUI's Docker daemon would expose other jobs and PC resources. | The operator can run a trusted checkout in a terminal on either machine. Verified with Gradle, a real Java Testcontainers test, a mapped HTTP port and cleanup. Automated remote Testcontainers still needs a disposable engine isolated from WebUI. |
| High, Nexus and scratch DB in one run | The original runner can use both | Networked targets and managed PostgreSQL or Redis targets remain mutually exclusive. | Open. Require a clean build resolving a private artifact and using an isolated DB in the same run before claiming parity. A separate offline run does not demonstrate this. |
| Medium, setup and rotation | Compose uses the original home. The runner secret is generated. | The previous importer copied credentials and settings once. Rerunning the link updated Gradle only. | New pairings read the original settings and environment files. Existing ones can link explicitly. PC setup generates independent secrets and preserves existing ones. [Pairing tests](../../native/connect.test.cjs) cover rotation, scoping and overrides. |
| Medium, tool discovery | Compose configures deferred discovery, model setup and inline views | MCP lists every granted schema by default. A reference configuration exposed 358 schemas, about 380 KB, compared with about 6 KB for seven qwen schemas. The numbers vary with the registry. | Open. Preserve tool authorization independently of model discovery. Verify actual model selection, tool use and view rendering through a chat. Direct MCP checks alone miss this. |
| Medium, missing data and services | Compose mounts the home and starts selected profiles | The paired home starts with an empty cache. WebUI cannot run administrative catalog refresh. Browser and graph services do not start with the PC worker. | Use the laptop sync command. Joern now has its own isolated service. Scripts, plugins, views, caches and workspaces are not automatically migrated. Keep Compose for remaining profiles. |

## Boundaries for release

SSH authenticates the two hosts. WebUI, the worker and the model bridge are
separate clients with different permissions. A model credential must never
authorize tools, and a UI credential must never authorize worker operations.
Do not ask users to paste credentials into chat or put them in command arguments.
The ability to execute Docker jobs and the ability to reach VPN destinations
both require explicit trust. A network grant cannot enforce read-only SQL or HTTP.

A usable release still needs a Windows run on a real VPN, testing from a
clean PC with an empty build cache, Testcontainers sibling isolation,
and evidence that a failing graph, browser or build service cannot be mistaken
for a healthy tool. See [the design gates](../rust-executor.md) and
[the validation history](native-executor-validation.md).
