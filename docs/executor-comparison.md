# Dev-tool architecture and parity

For the trusted personal setup, follow the [single-user refactoring plan and diagrams](single-user-runtime.md). The review below covers the earlier, access-controlled preview.

**First change I would make** — move the compile permission decision out of `config.getTests()`. Let a single target resolver tell discovery and execution what the current caller can run. Preserve the existing credential boundaries. The evidence points to policy decisions scattered across unrelated modules, especially when an account has a name other than `lab-ui`.

[Independent suite and reproduction](../test/independent/README.md) · [Measured results by case and module](../test/independent/results.json)

I compared the proposal's Node baseline `525b331` with `codex/rust-executor` at `4a5ab33`. The latter runs a **Node server plus a Rust coordinator**, optionally with a Rust worker. All source references below use the candidate unless marked baseline. To read a candidate file from the baseline checkout, use `git show 4a5ab33:lib/test-targets.js`. No application behavior was changed.

## What runs where

| Responsibility | Node baseline | Native preview |
| --- | --- | --- |
| Configuration | `lib/config.js` resolves a home, environment files, deployment settings and snapshots. | Rust reads startup JSON. The Node child still resolves application settings. SSH pairing can also generate a config and choose a separate data home via `native/session.cjs` and `lib/home-env.js`. |
| Identity and permission | `server.js` and `lib/access.js` resolve the caller and story. The registry checks tool and environment grants. | Same Node checks. Split mode adds a Rust gateway, private service credentials, explicit worker grants and per-run route permissions. |
| Storage | Node publishes text and SQLite catalogs, stores results on disk, manages workspaces and projects job state from operational storage. | Node keeps publishing. Rust reads catalogs and results, adds a dispatch journal on the coordinator and stores runs, reports and source blobs on the worker. |
| Execution | `tools-code.js` → `jobs.js` → `testrun.js` → local process or configured runner. | Same entry. Worker targets go through `native-runner.js` → Rust dispatch → worker → verified reports. Laptop-only mode continues to run builds through Node. |
| Recovery | Node reloads job records and retained output. | A Node job can link to a durable worker attempt. Rust persists an unknown state before sending a build and reconciles the original run ID. This is worth keeping. See `dispatch.rs:165–214` and `coordinator.rs:467–510`. |

### The dependency that changes the picture

| Source measure | Baseline | Preview |
| --- | ---: | ---: |
| Server JS files / physical lines | 311 / 42,630 | 315 / 43,898 |
| Rust files / physical lines | 0 | 32 / 11,801 |
| JS files referencing process environment | 42 | 54 |
| JS modules importing config / access | 158 / 106 | 161 / 113 |
| JS modules importing test-targets | 3 | 9 |
| Modules mutually reachable with the tool registry | 211 | 242 |
| Modules mutually reachable with config | **3** | **242** |
| Same config measure after omitting one import in the graph | 3 | **3** |

The original registry already has a large cycle. Config used to share a smaller one with access and security. In the preview, `lib/config.js:466` asks `test-targets.webui()` about the caller to compute `compileCheck`. That module imports config and reaches back into the registry via `buildAccess()` at `lib/test-targets.js:109–118`. The registry imports config at `lib/tools.js:9`. This joins the two groups. Removing only the config → test-targets edge from the dependency graph restores the smaller group. It leaves the registry's own coupling to address separately.

These are static paths in both directions. Many imports are lazy. The counts don't imply that one request executes 242 modules or that startup fails. I checked the literal-require counts for both groups against esbuild's parsed import metadata. The inventory excludes launcher scripts, UI and distribution files. Rust counts include inline tests.

## Independent run

| Profile | Shared checks | Additional worker checks | V8 functions hit | LLVM functions hit | LLVM lines hit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline Node | 84/87 | — | 948/2,711 (35.0%) | — | — |
| Rust laptop + Node | 84/87 | — | 885/2,629 (33.7%) | 129/796 (16.2%) | 1,100/7,190 (15.3%) |
| Rust coordinator + Node + trusted-local worker | 84/87 | 9/12 | 883/2,597 (34.0%) | 386/798 (48.4%) | 3,436/7,196 (47.7%) |

The common checks agreed on 85 of 87 outcomes, including two shared failures. Each profile passed all 11 identity checks, all 21 retained-result checks, both config reload checks and all three clean-restart checks. Six recorded builds survived a worker restart without an extra history entry. The two worker discovery failures involving a second account occurred alongside **correct enforcement** during probing or target validation.

Each profile advertised 359 tools for the fixture user. The suite invoked 12 distinct tools across its accounts. Seven serialized input schemas changed relative to baseline, including descriptions. They were `test_targets`, `test_run`, `service_env_plan`, `service_env_save`, `service_env_status`, `service_env_request` and `tla_path`. See `schemaDiff` for the actual additions and removals on `test_run`. Tool name parity alone says little about where a call runs.

V8 and LLVM measure different units. V8's denominator depends on compilation and loading. LLVM includes the compiled Rust library even in laptop mode. Compare profiles within a column. In worker mode the Rust SQLite reader reached 93.1% line coverage, report evidence 92.1%, dispatch 74.5% and worker code 59.8%. Runtime reached only 19.0%. The network broker, database and leases need separate tests on the intended Linux host. The fixture used macOS loopback, Node 24.22.0, Rust 1.100.1, generated data and an unsandboxed worker. This measures the new suite, excluding the existing project test suites. Live services, SSH, VPN, Docker, JVM builds, WebUI and crashes in flight remain unverified.

## Reproduced failures and contract differences

The tests use explicit expectations. The choice of behavior for ambiguous inputs is called out below.

| Impact | Observation and source | Recommended correction |
| --- | --- | --- |
| High, worker usability | A second non-admin account has an explicit grant on `bench`. Discovery names `local` as default and advises omitting target, while the same resolver disallows laptop execution. Only `lab-ui` gets the configured default. `lib/test-targets.js:45–46,95–104,120–136`, `lib/tools-code.js:433–435`. The manual also tells non-admin users to specify a target in `docs/native-executor.md:509`. | Return an allowed default or null with “choose a target”. Never silently select a live route. |
| High, stale policy | Revoking an unrelated reader token in file-based split mode makes the coordinator stale. The UI account sees restart required. The peer still sees `bench` available, then a probe rejects it. Only the WebUI branch checks configuration in `lib/tools-code.js:363–370`. Rust checks it for everyone in `coordinator.rs:697–700`. | Report freshness consistently for all callers. Track pairing policy separately from ordinary token edits. |
| Medium, host capability | A reviewed `postgres:true` target on a trusted-local worker appears available. Its probe rejects PostgreSQL. `lib/test-targets.js:62–65,130–136` drops the metadata but leaves the target valid. See `coordinator.rs:701–703` and `worker.rs:429–430`. | Reject impossible transport and service combinations during config validation. Distinguish manifest validity from probe health. |
| Medium, both | A two-generation SQLite cache without its text mirror answers `catalog_search`. `find` calls it empty. See baseline `lib/tools.js:40–44`, `lib/catalog.js:133–139` and native `catalog/mod.rs:216–236`. | Consult the index before returning an empty-cache message. Keep the text fallback for legacy homes. |
| Medium, both | A throwing `test.todo` became a failed test in all profiles. The Node runner itself exited 0 with one TODO and zero failures. Both parsers prioritize the failure event over its TODO flag in `lib/node-test.js:53` and `native/src/reports.rs:66–70`. | Preserve TODO explicitly or use the existing skipped category. The suite expects the latter and an all-skipped verdict when no actual test passed. |
| Low, baseline | `catalog_search` with zero limit on a text cache returned all 61 matches. Rust returned 50. The schema accepts zero. The test uses the advertised default of 50, consistent with SQLite. See baseline `lib/catalog.js:104–118`, `lib/catalog-store.js:60–64` and native `catalog/mod.rs:225–231`. | Set a positive minimum or normalize once at the tool boundary. |
| Low, native compatibility | With U+0085 between two terms, Node returned zero hits and Rust returned three. JS splits on ECMAScript whitespace. Rust uses Unicode whitespace plus BOM. See `lib/catalog-store.js:59` and `native/src/catalog/mod.rs:75–89`. | Define one separator set for the wire contract. The test preserves legacy behavior. |

## Additional findings from source review

These are code paths and risks I identified without reproducing the associated failure in the suite. File names ending in `.rs` are relative to `native/src/`.

### Configuration and access

1. **The caller affects a configuration getter.** `config.js:435–466` mixes build defaults, filesystem discovery and the current role. `test-targets.js:139–144` hashes this effective config for job deduplication. Consequently a permission change can also change the key for otherwise identical work. Compute permission at admission and hash only inputs that affect the build.
2. **Names encode product features.** Eight JS files in the server inventory and five Rust files mention the pairing names. Examples include semantic routing in `lib/semantic-code.js:10–16`, schema filtering in `lib/tools.js:1156–1164`, terminal commands in `lib/workspace-editor.js:21–33`, and the combination of networking with PostgreSQL in `lib/test-targets.js:66–74` and `coordinator.rs:205–239`. Keep those names in the pairing template. Model each feature with explicit grants and supported operations.
3. **Changing launch mode changes how the same files are interpreted.** The baseline reads an explicitly named env file. The candidate also discovers conventional files. Standalone `getEnv` reads a single explicit file directly, while lists, discovery and paired homes call a shared selector with ambiguity checks. A conflicting pair of settings can fail at different times. See baseline `lib/config.js:214–216`, candidate `lib/config.js:247–260` and `lib/home-env.js:3–32`. Have one loader return the effective file list and provenance at startup.
4. **Two parsers can disagree on a worker target.** Node interpolates `tests` before resolving a target. Rust `up` reads raw JSON, then compares worker and binding fields against it. A placeholder can resolve successfully on one side and fail on the other. The candidate JS loader also strips a UTF-8 BOM while the Rust startup path passes bytes straight to serde. See `lib/config.js:145,436`, `coordinator.rs:122–200,1197–1206`. Validate a single normalized, non-secret manifest before declaring readiness.
5. **Current configuration has multiple meanings.** Node tracks file metadata and can retain the last good revision. Rust file-based startup compares all config JSON and a digest of the main env file. SSH sessions compare the saved connection record. See `lib/config.js:105–179`, `coordinator.rs:64–69,107–121`. Distinguish application revision, connection revision and running-job revision. Show which one is stale.
6. **Ownership varies by resource.** The base scope combines principal and story. Worker job ownership adds the WebUI user. Scheduling uses principal and WebUI user, while workspace run history uses scope, workspace and target. Database snapshots add the scheduling principal and optionally the network context. See `lib/access.js:10–28`, `lib/native-runner.js:67–99,327–369`, `database.rs:109–144`. Some resources intentionally span chats. Give each resource one documented owner type and use it across save, list, resume and cancel. The suite did not establish any cross-user disclosure.

### Storage and failure handling

7. **An overridden cache is only part of the backup.** `catalog/mod.rs:374–376` respects `DT_CACHE_DIR`. Dispatch receipts and the trusted-local worker use paths below the data home's literal `cache/` in `coordinator.rs:465,1259,1378`. With a separate cache, a backup of that cache omits recovery data. Print a resolved storage map including the real worker home and journal versions.
8. **Result writes and catalog pins have separate lifetimes.** Both versions retain generation references before writing a result. An interrupted or failed write can leave a pin without a result. Pruning a result also leaves the pin for explicit release. The reference budget is 10,000. See `lib/results.js:17–23,60–87` and `lib/catalog-references.js:23–32`. Add reconciliation with an explicit dry run for unreferenced pins. Preserve intentionally retained evidence.
9. **Size limits can disagree.** `saveView` counts UTF-16 code units while `saveTool` counts UTF-8 bytes. Both use a nominal 20 MB ceiling. Both readers also need the full tool header inside 8 KiB, even though the saved owner can include long allowlists. See `lib/results.js:162–190`, `lib/access.js:19–24`, `catalog/results/mod.rs:133–165,227–239`. Store a compact owner reference, enforce byte limits and test a long legitimate grant list.
10. **Disk pressure can consume all worker slots.** Completed jobs, evidence parts and source blobs accumulate independently of Node result cleanup. Worker publication retries every five seconds while retaining the reservation. That preserves evidence during a transient outage, but a persistent storage failure can block new work indefinitely. See `worker.rs:110–112,297–328`, `journal.rs:162–236` and the documented reclamation gap in `docs/native-executor.md`. Add low-space admission checks, visible degraded status and a retention policy that protects active transfers.
11. **Error classification is too coarse.** Native API errors other than missing runs become HTTP 400 in `lib.rs:78–95`, including internal failures. Node handles changed config via a message regex and retries every polling exception as a reconnect until its deadline in `lib/native-runner.js:51–64,281–308`. Rust can already know a run was never dispatched in `coordinator.rs:604–607,644–650`. Return typed terminal, retryable and unknown outcomes. Retry observation only and preserve the original run ID.
12. **Recovery recomputes part of the verdict.** Live Node processing can report a compilation error from build output. Rust's recovery summary classifies an empty report as no tests. The bridge only prefers its local result if verdict and counts agree. See `lib/testrun.js:443–461`, `reports.rs:181–211`, `lib/native-runner.js:104–130`. Persist one verified verdict or share the classification specification. Add a JVM compilation failure followed by a restart.
13. **The worker clocks and local wait budget can diverge.** Node starts its deadline before staging. The coordinator computes expiration after snapshot and transfer, then the worker compares it with its own clock. See `lib/native-runner.js:279–305`, `coordinator.rs:395–455`, `worker.rs:202–210,363–364`. Long uploads or clock skew can leave the observer timing out early. Test delayed staging and a skewed worker, then report submission and execution budgets separately.

## A smaller model for maintenance

Keep **config, storage and execution environments** as the three domains. Pass the caller as request context. Authenticate once at the entry point, recheck current grants when resuming or cancelling, and keep machine credentials local to their transport adapters.

| Domain | Owns | Single question it should answer |
| --- | --- | --- |
| Config | Source files, defaults, pairing overlay, named data environments and target declarations | Which settings and revisions are active? |
| Storage | Resolved paths, typed owners, catalogs, workspace files, jobs, receipts, retention | Which record belongs to this caller and what is durable? |
| Execution environments | Reviewed targets, local or worker placement, network grants, dependencies and capabilities | Where can this operation run, with what inputs and limits? |

For example, a user can read catalog `indexed`, own a workspace in story `desk` and run on worker target `bench`. Those are three separate facts. The bearer credential establishes the caller. The role and explicit grants constrain the action. The credential itself stays out of the execution plan.

**Suggested order**

1. Remove the target-policy import from config. Resolve permission from caller, settings and target capabilities at the tool boundary. Keep an automated graph check that config cannot reach the registry.
2. Feed `test_targets`, MCP schemas, terminal hints and `test_run` from the same resolver. Return separate fields for allowed, supported, current, probed and default. Keep worker-side validation of the submitted plan.
3. Make the storage map and the job-to-run binding explicit. Retain the coordinator journal, generation fences and verified reports. Test stale grants, interrupted publication and recovery before changing the file layout.
4. Resolve the seven checks above and keep the independent suite as a migration gate. Expand next into Linux Docker leases, JVM failures, cancellation during staging and the SSH pairing lifecycle. The preview still delegates the broad tool surface to Node.
