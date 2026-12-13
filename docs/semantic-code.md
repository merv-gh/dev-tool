# Semantic code, editable ports and retained commits

The optional Joern worker parses Java and JS/TS outside the tool server. dt ships its worker, query engine, views and analysis scripts together; file-projections is not a runtime service dependency. Native `code_search` continues to work without Joern.

## Enable

`git pull && ./run.sh up -d` enables the worker by default, including installations with older nonempty `COMPOSE_PROFILES` lists. The launcher creates a shared `DT_SEMANTIC_TOKEN` once, supplies `http://semantic:4110`, builds updated worker layers and recreates Node services when the bundle changes. `--no-semantic` or `DT_SEMANTIC_ENABLED=0` disables the local worker; `--tools-only` disables all optional services. Existing tokens and custom endpoints are preserved. Starting the worker does not parse repositories; `semantic_index` or the automatic missing-analysis step in `architecture_service` starts parsing.

For direct Compose use, set `DT_SEMANTIC_TOKEN` to a new secret of at least 16 characters and `DT_SEMANTIC_URL=http://semantic:4110`, then run `docker compose --profile semantic up -d --build semantic dt`. After source edits, run `npm run build` first. The worker has no published port or Docker socket; only dt needs its authenticated API. A separately hosted worker uses the same URL/token settings (disable the local worker with `--no-semantic`).

Use `./run.sh --no-webui up -d` to keep the worker and other configured supporting services while attaching dt to an existing Open WebUI. This skips the bundled chat and its setup job, unlike `--tools-only`, which skips all optional services.

The image pins Joern `4.0.564` by digest. The first build downloads that image and the Node runtime. The main app does not download or install analysis packages. Configuration can alternatively use `semantic.url`, `semantic.token` (an environment reference), `semantic.timeoutMs`, `semantic.waitMs` and `semantic.maxProjectionBytes` in `config.json`.

Default worker reservations are 12 GiB per parse, 6 GiB per query and 24 GiB total, in a 26 GiB container. JVM heap uses about two thirds of the reservation. `DT_SEMANTIC_PARSE_MEMORY_MB`, `DT_SEMANTIC_QUERY_MEMORY_MB`, `DT_SEMANTIC_MEMORY_MB`, the corresponding `*_CONCURRENCY` settings, `DT_SEMANTIC_CONTAINER_MEMORY` and `DT_SEMANTIC_CPUS` tune admission and container limits. Leave headroom for native AST generation and the OS. Two independent slot pools share the memory budget and rotate between waiting owners. Deep queries have a hard deadline including a bounded startup allowance.

## Joern performance

The semantic image compiles the three shipped Scala programs once during its
build. Java 21 runs the compiler and analysis jobs. The worker keeps one
warm Java frontend and one query JVM. Each slot runs one command at a time,
retires after 64 commands or two idle minutes and is discarded on cancellation,
failure or a change of owner. Queries reopen the selected graph each time.
Additional concurrent jobs use separate processes. The worker disables warm
slots when the sum of all configured slot reservations exceeds the memory
budget. A script digest mismatch or missing class selects the script launcher.

### Incremental Java indexing

A method-body edit can reuse unchanged Java files from the last successful
frontend run. The worker compares content hashes and Java declarations, then
replays detached syntax nodes and edges into a fresh graph. It recomputes
type inference, linking, control and data flow, and the projection. Every
result still has its own source digest, revision set and retained graph.
A new file, removal, declaration change, changed non-Java input, uncertain
syntax or more than 64 changed files forces a fresh frontend pass. A full
snapshot is still transferred on a cache miss. The cache is in memory only.
Uploads above 16 MiB or 10,000 files, JS/TS and explicit `reparse:true`
use the separate frontend. Query JVM reuse applies to both languages.

Check `analyses[].incremental` for file counts and `jvm` for the process mode.
Set `DT_SEMANTIC_IDLE_MS` to adjust the idle limit. Set
`DT_SEMANTIC_REUSE_JVM=0` to disable reuse and incremental parsing, or
`DT_SEMANTIC_PRECOMPILED=0` for the original script launcher. Recreate
the semantic service after changing settings.

### Reading the source-to-sink view

Open a path result or a change trace. Use **Services**, **Classes** and
**Steps** to change the depth, or click an individual frame to expand it.
The horizontal layout borrows from [Speedscope's views](https://github.com/jlfwong/speedscope#views).
Read left to right in retained path order. Repeated visits stay separate.
Frame widths reflect visible steps and carry no timing information.

![Illustrative order flow with the starter expanded](screenshots/joern-source-flow.png)

When a path extends beyond the viewport, use the overview above it to jump
to a service, library or boundary. On paths with 12 or more steps, drag the overview slider to a specific
occurrence. Its bars show call depth where the graph records call edges.
Value-only sequences have no inferred stack. Use **Home** or **End** to
jump to either endpoint and the arrow keys to move one step at a time.
Select a step to open its exact Bitbucket file and line when configured,
or prepare a source read against the retained index. Expand the full evidence
for call edges, mappings, conditions and gaps.

Flow maps show one shortest retained control/call route per reachable effect
or exit for the chosen entry. The state graph below retains alternate branches
and loops. The service dossier uses the indexed entry-to-boundary paths and
keeps their individual Joern evidence links. Neither view implies runtime
execution or a proven distributed value flow.

### Tracing callbacks in a Java starter

Rebuild the semantic worker after upgrading. Run `semantic_index` for the
service to obtain a new analysis ID. The service architecture collector
automatically refreshes split or legacy Java graphs. Explicit analysis IDs
remain pinned to their original graph and enrichment version.

For example, the live orders fixture includes a library injecting
`ProcessHandler<String>` and a list of handlers. A service implements the
abstract hook of a library base class. Start the trace at the library entry
to see the callback into the service, including its argument value.

```json
{
  "analysis": "<combined Java analysis ID>",
  "from": {"kind":"method","repo":"P/ledger","name":"receive","parameter":"payload"},
  "to": {"kind":"call","repo":"P/orders","name":"saveOrder","argument":1}
}
```

Pass this to `semantic_trace`. Use `semantic_query` with
`operation:"callers"` and `target:{"kind":"method","repo":"P/orders","name":"doProcess"}`
to find the calling template. The worker matches retained receiver types,
inheritance and Java binding signatures before computing data flow. Erased
generic bridges require a compatible argument type. Dynamic candidates
carry a runtime caveat. Profiles, qualifiers, proxies, reflection and
conditional bean selection can still change which handler actually runs.
Control-flow queries stay within one method. A missing path does not prove
that a callback never runs.

### Incremental worker benchmark

Run with Java 21 on PATH and JOERN_HOME pointing to the unpacked Joern
4.0.564 CLI directory containing lib/ and frontends/.

```sh
node dev/benchmark-joern-incremental.js --classes 1000 --runs 3 --out /tmp/service.json
node dev/benchmark-joern-incremental.js --library --classes 1500 --runs 3 --out /tmp/starter.json
```

The harness adds linked synthetic classes across the orders service and
three internal library modules (web starter, audit and Kafka) in the
Bitbucket fixtures. It submits complete snapshots to the real local HTTP
worker. The table shows median wall seconds over three guard edits on an
Intel Mac, including upload and polling through readiness. Both modes use
precompiled scripts. Each query pair shows fresh JVM / session time,
including the first cold query in the sample.

| Edited module | Java files | Fresh build | First session build | Session edit | Data flow | Control flow |
|---|---:|---:|---:|---:|---:|---:|
| [Service](benchmarks/joern-incremental.json) | 1,017 | 23.043 | 21.443 | 2.649 | 2.911 / 0.270 | 2.760 / 0.110 |
| [Starter](benchmarks/joern-incremental-library.json) | 1,517 | 29.893 | 22.353 | 4.829 | 3.420 / 0.329 | 3.139 / 0.168 |

Every edit rebuilt one file. The harness compared all projection records
(7,177 and 10,680 respectively) and both query results against fresh builds,
ignoring record order. It checked the original guard on the retained graph.
A declaration edit invalidated every fragment and took 2.887 and 6.582
seconds respectively with a warm JVM. The 8.7× and 6.2× edit improvements
combine JVM, JDK type solver and syntax reuse. Production repository sizes,
class complexity and host load can change those ratios.

### Measuring script performance

New analysis manifests expose `timings.parsingMs` and `timings.enrichingMs`.
These describe the original build even on reused analyses. Worker query jobs
record `timings.queryingMs`. Each interval covers the child process including
JVM startup. Queue time, HTTP transfer and client polling are outside it.

On an Intel i9 Mac with Java 21 and a 3 GiB heap, three paired runs on
103 Java files gave these median child-process times.

| Phase | Script launcher | Precompiled | Speedup |
| --- | ---: | ---: | ---: |
| Enrich graph and emit projection | 19.77 s | 4.28 s | 4.6× |
| Cross-library data flow | 18.34 s | 2.74 s | 6.7× |
| Local control flow | 16.81 s | 3.28 s | 5.1× |
| Method flow map | 19.38 s | 2.99 s | 6.5× |

Compilation took 17.18 s once. The shared Java parse took 17.46 s once.
Neither is part of the medians. These measurements cover process startup
and analysis on a small synthetic project. They do not predict end-to-end
latency on a production service.

To reproduce the [paired benchmark](benchmarks/joern-performance.json), set
`JOERN_HOME` to an extracted Joern 4.0.564 `joern-cli` directory and put Java
21 on `PATH`. Joern's macOS scripts also require `greadlink`.

```sh
node dev/benchmark-joern.js --runs 3 --classes 100 --out /tmp/joern-performance.json
```

The benchmark parses the orders, ledger and storage Java fixture plus 100
generated classes once. Both launchers enrich copies of the same raw graph.
Queries use one shared retained graph with a fresh JVM for each invocation.
The benchmark alternates launcher order and checks all JSON records, ignoring
only record order. It also checks the transitive data flow and the false
branch of `id <= 0`. Run with `--classes 0` for the minimal case. Timings
depend on hardware, graph size and host load. Cached queries skip both launchers.

## Tools and revisions

For before/after feature work, see [branch data-flow comparison and verification](joern-branch-comparison.md). Comparisons can select a method parameter and a particular sink argument. Model JSON is compact by default; full evidence stays in the inline view.

- `semantic_capabilities`: configured engine, supported operations and last observed worker limits.
- `semantic_index`: build from an existing `revisionKey`, repository index or pinned service passport. Java sources in one dependency closure share a graph by default, preserving each repository, SHA and location. Use `composite:false` for separate graphs. Only use `composite:true` across independent roots when they belong to the same application. Without a target, list analyses; `versions:true` includes retained generations. `reparse:true` creates a new generation.
- `semantic_search`: symbols or ports, with exact analysis/revision-set selectors and paginated compact results.
- `semantic_query`: callers, callees, neighborhoods, paths, slices, guard evidence, revision comparisons and entry-to-exit state maps (`operation:"flowmap"`). Choose `reachability`, `controlflow` or `dataflow`; inspect the returned proof status and gaps.

Indexing and expensive queries return an owned job quickly. Observe with the same tool and `job`, or inspect/cancel through the existing jobs/runtime tools. Cancelling stops queued or running Joern work and waits for process cleanup. Resource exhaustion is a visible failure; it does not start an unbounded retry loop.

Use the returned `revisionSet` or `analysis` ID in subsequent queries. The cache key includes source content, commit, dependency bindings, language, engine image/version and script digest. Composite keys include all origins. Each generation retains its binary CPG on the worker and its streamed projection/manifest in dt. Compact SQLite navigation is built from that projection outside the request thread. A failed or cancelled build leaves previous generations and aliases intact. There is no automatic deletion of pinned semantic history.

Unchanged inputs reuse their saved generation. Changed inputs always receive a freshly linked graph. Published aliases are distinct from exact retained IDs; use exact IDs for reproducible investigations. A missing pinned source never silently selects a newer library version.

## Correct missed or incorrect detections

`semantic_ports` lists typed HTTP ingress/egress, Kafka consume/produce, database read/write, scheduled callbacks and internal-library ports. `passport_adjustments` reads original detections, effective ports, a revision and correction history. `passport_adjust` adds, corrects or disables a port with a reason and `expected_revision`; use null only for a new overlay identity. A concurrent change returns a conflict rather than overwriting someone else's edit.

Corrections are separate from generated passport JSON and survive refresh. They belong to the authenticated principal/story and the exact service/environment/repository/commit identity. Passport description, owners, tags and notes are editable through the same revision/history contract. Missing source or transport locators remain explicit gaps. Shared catalog rebuilds use original detections; private edits are composed at read time. Manual evidence stays labeled `declared` and never becomes observed runtime proof. HTTP `base_path:""` records a known empty prefix; null means unknown. Exact `handler.call` source locators bind egress ports to concrete value arguments.

In Admin, **Semantic & ports** provides editable tool arguments, job progress/cancel, retained analysis selection and guided port operations. The passport page shows effective ports and links to that editor. Open WebUI receives native inline semantic and port views with the normal sandboxed result transport. Routine indexing summaries collapse; paths, evidence, guards and failures remain inspectable without long file listings.

The service showcase includes effective ports, passport metadata/history and retained semantic analyses, with a direct editor link. These are local reads and do not implicitly enqueue a parse. Its sections collapse independently; selecting a step reveals the corresponding section.

## Meaning and limits

Call reachability, control-flow paths and value flow are distinct. Deep value slices execute Joern against the retained enriched graph. Distributed paths use explicit environment-qualified ports, dependency bindings and field mappings. Unknown dispatch, schema/mapping gaps and alternate implementations remain visible. A table read is a data dependency, not proof that a table write triggers a service; scheduled callbacks have separate control edges.

Guards and validation calls are source evidence. A condition's presence does not prove enforcement on every path, feasibility, transaction commit or universal business invariants. Assertions retain their applicable region and status. Manual declarations, static candidates and actual test/trace observations must remain distinguishable.

Scopes are enforced for worker jobs, retained analyses, saved results, cancellations and manual corrections. The worker API accepts only vendored named queries. Raw Scala is not a normal tool, and a Joern interpreter is not used as a security boundary.

For a whole entry investigation, [entry-to-exit state maps](entry-exit-flow-map.md) retain decisions, data changes, callee bindings, exits, boundary evidence and assumptions in one navigable view.

## Verification

`node --test test/semantic-runtime.test.js test/semantic-query.test.js test/passport-overrides.test.js test/semantic-ui.test.js` covers cache/runtime behavior, query semantics, editing and presentation. The exact available test files are discoverable under `test/semantic*`.

Set `DT_SEMANTIC_LIVE_URL` and `DT_SEMANTIC_LIVE_TOKEN` and run `node --test test/semantic.live.test.js` for real Joern parsing, saved-CPG value queries, transitive Java source origins, TypeScript, new Git commits/reparse, manual evidence and Open WebUI's actual inline HTTP response. Without those settings the live test is explicitly skipped. Test reports do not imply a production-sized latency guarantee.
