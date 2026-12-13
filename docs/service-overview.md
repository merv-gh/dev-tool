# Service overview

Open **Admin → Overview** at `/admin#overview`. Select the environment and task first. Search for a repository, route, topic, table or library. Refresh rereads the cached catalog. Use **Index** to refresh the underlying sources.

- Health is the last Consul sample. Check the timestamp before relying on it. Unknown means there was no sample. A failed refresh marks retained samples stale.
- Select an entry to see its indexed boundaries and possible peers. Arrows run from callers to handlers, producers to consumers, and writers to readers. A double arrow marks shared writers. Follow a peer to inspect the opposite side.
- The evidence includes matching Joern ports, native code sites and passport declarations. A library candidate means the dependency contains that site. Runtime wiring, AOP activation, routing and actual execution still need verification. Check the displayed gaps. An empty list cannot establish absence.
- Route-only matches may have multiple candidates. Kafka and table names can coincide across installations. Known database and cluster conflicts exclude a match. Missing identities leave uncertainty.
- **Start workspace** opens or reuses a checkout in the active task. For multiple existing checkouts choose the intended one. **Run tests** executes the full project build with JVM diff coverage enabled. Only run builds from repositories you trust. This can execute repository code on the configured runner.
- **Diff coverage** retrieves the retained report for the chosen checkout. The denominator counts changed executable lines against the checkout base. Missing mappings, stale results and unmeasured changes cannot establish complete coverage. A passing test may still miss the changed line.

## Local verification

With Java 21, Maven and Playwright Chromium installed, run `DT_TEST_MAVEN="$(command -v mvn)" node dev/check-overview.cjs`. The smoke test uses a local Git remote and separate fixtures for boundary discovery and code coverage. It checks all three protocols, a library site, workspace creation, a real build, retained JaCoCo results, peer navigation and a mobile viewport.

## Trace a control-flow defect

For a known entry method and downstream call, use the existing `change_investigate` tool. Supply one exact repository key in `repos`, or a task checkout in `workspace`. Set `target` to the bare entry method name and `sink` to the bare call name.

```json
{"repos":"DEMO/stock","target":"reserve","sink":"debit"}
```

The paired investigation prepares Joern, then queries dataflow and controlflow on the same revision set. While the job is running, repeat the original arguments with the returned `job` ID. Review the file, line, node ID, guards and gaps. Overloads or multiple sites may require narrower selectors in `semantic_query`. A control predicate on a path does not imply that both operands are assigned to the sink.

If you know only the indexed source path, use the following form.

```json
{"repos":"DEMO/flow","target":"Batch.java","joern":true}
```

The index resolves local method calls in that file. A single pair starts both Joern queries. With zero or multiple pairs the tool returns a count and up to twelve choices. It does not silently select the first call. For a checkout, use the workspace path investigation to establish edit scope and supply the two method names for a paired traversal.

## Live repair benchmark

Use Java 21, a disposable loopback semantic worker and a disposable loopback Open WebUI instance with auth disabled and Qwen available through Ollama. Run from the checkout.

```sh
DT_SEMANTIC_LIVE_URL=http://127.0.0.1:4110 \
DT_SEMANTIC_LIVE_TOKEN="$DT_SEMANTIC_TOKEN" \
DT_WEBUI_URL=http://127.0.0.1:24888 \
DT_EVAL_MODEL=qwen3.5:9b node dev/check-qwen-joern.cjs > proof.json
```

The harness indexes only the Java application. Qwen receives a symptom and a directory of indexed calls, then selects a file. The harness calls `change_investigate`, polls for both traversals, checks the Git revision and source digest, and sends the source, value paths and reachability conditions through Open WebUI's chat completions API. The model must cite the arithmetic node from the graph and supply one original line and its replacement. The response schema contains free strings. There are no candidate edits, operator lists, failing examples, test feedback or repair retries.

The harness compiles the baseline and the exact proposed edit separately in disposable directories. Hidden Java probes check 520 reservations, 320 ordered payment sequences and 112 shipping combinations, including cases with no effect. Any missing evidence, malformed edit, incorrect citation or failed check makes the command exit nonzero. The benchmark tests model selection of a file and generation of a patch under automatic graph retrieval. It does not establish autonomous tool selection, browser interaction, or that the model needed the graph to solve the issue.

To compare another model on a trusted local trace, add `--reuse-graph proof.json`. This still sends both requests through Open WebUI and runs the probes. It checks revision and digest equality but trusts the supplied paths. The report marks this with `reusedGraph`. Use a fresh run for independent verification.

The repair and citation verdicts are separate. A green Java probe means the edit passed the behavioral matrix. The benchmark still exits with a failure if the model cited a sink argument instead of the upstream arithmetic node. CI recompiles the recorded edits and checks their reported verdicts against the saved messages and graph. It does not rerun inference.

## Observed results

The local Open WebUI 0.12.4 runs used Ollama on CPU, Joern 4.0.564 and Java 21. The tickets never named methods, sinks, lines or operators. The harness specified a control-flow task and a one-line response format. Qwen selected the file and generated the replacement. The harness performed the retrieval and grading.

- [Qwen 3.5 9B](benchmarks/qwen-joern-fix.json) generated all three passing repairs on its first edit for each ticket. It corrected the equality boundary, continued past a nonpayable item and blocked shipments when either disqualifier was present. All 952 checks passed. Each cited ID occurs on a real Joern value path. It cited `units`, `net` and `ordered` instead of the arithmetic operations, so all three strict citation checks failed.
- [Qwen Coder 3B](benchmarks/qwen-joern-3b.json) changed the batch early return to a loop continuation and cited node `30064771083` for `gross - fee`. It passed all 320 ordered sequence checks. Its stock edit returned success without debiting the order and failed the probe. The dispatch request lost its connection before the first response. The isolated dispatch run supplied a multiline block as a single original line. The source matcher rejected it.
- [Other trials](benchmarks/qwen-joern-comparison.json) include earlier prompts asking for a diagnosis, the shorter edit-first prompt on 2B, and the isolated 3B dispatch run after the connection failure. The 2B model selected the right files but produced no verified repair. In a separate initial routing experiment 2B also mixed up caller and callee names on all three tickets. This motivated file-based lookup.

For the comparison runs the harness reused the original 2B graph capture and omitted the earlier model responses. To run one case, append `--case Dispatch` (or `Batch` or `Stock`). Keep transport failures separate from model results.
