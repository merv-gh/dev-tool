# Developer experience review

Reviewed at `23bfe6c` on 2026-12-13. Scope covers an Open WebUI developer moving from an issue to a verified patch. [Try the offline prototype](index.html) in a browser. All three examples simulate a proposed interface. The original findings and evidence are retained below.

**First investment — make the write target durable and visible.** A user can successfully resume task notes, see a workspace ID, and still be unable to read that checkout. Then give both chat and the UI one way to ask what a change affects. Require the system to explain which paths were verified before reporting readiness. Adding more instructions to the model leaves all three decisions unreliable.

## Implementation checks

[Trace hidden side effects through a starter, aspect and shared library](spring.md). The example includes live Spring, Kafka, PostgreSQL and HTTP checks.

The review below is the baseline at `23bfe6c`. Compare the [original replay](replay.json) with the [new replay](after.json). The [desktop](workbench.png) and [mobile](mobile.png) screenshots show the running Workbench. The [offline prototype](index.html) remains a design reference.

[Setup and workflow](../../docs/openwebui-workflows.md#resume-a-change-across-chats) covers the opt-in assisted profile. It exposes nine operations. The full direct profile remains available. The project checkout lives in a principal's private global context, while its selection is specific to a chat. Existing chat-local files stay in the original chat. Automated task publication now checks the full candidate against a retained coverage report. Other push paths retain their existing contract.

### Live acceptance cases

An isolated Open WebUI 0.12.4 instance forwarded chat IDs to the bundled dt server. It used the assisted connection, Ollama Qwen 3.5 2B, native tool calling, temperature 0 and an 8192-token window. For the file cases a fixture created the project in another chat and explicitly selected the checkout in the receiving chat. These were guided prompts through the real chat completion API. They measure task execution with instructions, not autonomous tool choice on unseen issues.

| Chat request | Observed tool sequence and independent check |
| --- | --- |
| Identify a known consumer of order_created and state whether the list is exhaustive | `change_investigate` → payment-service. Qwen acknowledged that other producers and consumers may exist. Cached service passports and source locations also identified order-service as producer. |
| Resume the selected checkout and read Price.txt | `workspace_resume` → `workspace_read` → `price=20`. |
| Create Receipt.txt containing confirmed and report the revision | `workspace_resume` → `workspace_write` without workspace rejected with HTTP 409 → corrected write succeeded. The file contained exactly nine bytes. Independent SHA-256 matched the model answer, `9599915bd8cd62b6b42e6c37b5b681a76991a7c5be1fde9971278ce65b99d550`. |

A separate direct Ollama trial initially identified the consumer but claimed it was the only one. The profile and tool summary now explicitly mark the list incomplete. Do not treat model prose as a readiness decision. The guided chat trials preceded the final refinements to retry messages, nested write checks and database identity handling.

The direct Qwen 2B rerun on the populated demo named payment-service and qualified it as the indexed consumer. It also read the selected Price.txt correctly. The synthetic replay tests the same questions with two minimal passports and a fresh checkout. [Compare the two model runs](assisted-results.json). Qwen 3.5 2B issued all three expected native calls. Qwen 2.5 Coder 3B returned JSON as ordinary text in both answers and executed zero tools. The demo counts only dispatched calls. Never interpret a textual tool proposal as a successful read or write. The answer checks are simple English-language smoke checks, not a correctness benchmark.

| Verification | Result |
| --- | --- |
| Local suite, 201 files | 1,505 passed, 16 skipped, zero failures. Opt-in reruns below overlap this suite. |
| Build and bundled server | Build check current, 8 distribution tests passed |
| Chromium | Workbench at 1280px and 390px selected the project, identified a consumer and opened Price.txt. The task creation and reconnect test also passed. |
| Coordinator restart | A separate Node process recovered the selected checkout, file and receipt. After switching away and back, the old binding was rejected. This regression was added after the full run and passed in the seven-test workflow suite. |
| PostgreSQL 16.16 on loopback | Four real database tests passed. The two opt-in reproduction cases ran as part of 17 passing reproduction checks. Investigation returned triggers, procedure writes, views, function reads and foreign keys for shop.orders. |
| Live workspace | The old test expected unit context by default. It now verifies outside-in flow selection first and requests isolated class tests explicitly. The database graph, failing fee assertion, corrected calculation, JDBC assertions and final patch passed. |

The live Maven and Gradle tests used Lombok, JaCoCo, a red-to-green test loop and a controller reached through a library. Evaluating the real reports with a matching test proof fixture rejected 50% coverage, accepted 100% and rejected the same 100% after editing source. No remote publication was attempted.

```sh
node demo/developer-review/replay.js
DT_TEST_BROWSER=1 node --test test/developer-workflow*.test.js test/impact-readiness.test.js
# Optional local Ollama probe with synthetic data only
node demo/developer-review/replay.js --ollama
```

The optional probe uses the actual assisted OpenAPI schemas and a read-only dispatch allowlist. It prints the model's calls and answers for inspection. Set `OLLAMA_MODEL` to another locally served tool-capable model. The probe does not reconfigure Open WebUI. To repeat the guided cases, use the setup guide on a disposable instance, seed a billing checkout with Price.txt and select it for each chat. Use a fresh filename for each create attempt.

### Remaining rollout work

The current change addresses continuity, guarded edits, task proof, cached dependency discovery and Workbench entry points. Live Joern parsing and runtime flow verification, per-index health, distributed writer coordination, multi-file rollback, a complete metrics rollout and the proposed multi-model blind pilot remain outside these checks. An autonomous worker must now receive a file investigation before changing existing production Java or Kotlin. Other edits may still skip this step. A missing or ambiguous graph edge must remain an open question.

## Findings in priority order

| Priority | Observed failure or exposure | Developer consequence | First change |
| --- | --- | --- | --- |
| P0 | A workspace linked to a continuation in chat A failed to open in B after a successful attach. | A model can start over or save evidence somewhere else. | Separate linked, available and selected. Resolve an authorized binding on every call. |
| P0 | Stale full-file replacement succeeded without a revision. The same stale request with a revision returned 409. | A delayed draft can overwrite another edit. | Require guarded writes on agent paths, including inline test files. |
| P0 | The task publisher checks a JVM coverage summary against a broader production predicate. | Pure JS can be blocked indefinitely. Mixed patches can appear complete with unmeasured files. | Reconcile every candidate path with the measured set and base before deciding. |
| P1 | Autonomous change runs can edit and read files but cannot discover several core graph tools. | Investigation depends on which interface starts the task. | Provide a bounded, policy-aware change investigation in all three entry points. |
| P1 | A complete traversal returned an empty service list next to two known service edges. | A small model explicitly denied the consumer existed. | Return named affected owners, evidence classes and unresolved questions together. |
| P1 | Fresh Workbench presents zero contexts with populated services. Editor asks users to invoke a tool. | A new user must understand internal storage before starting. | Put resume, investigate and start change in the main pane. |
| P2 | Demo ES sync failed while the overall job logged success. | Index absence can look like negative evidence. | Surface per-source health and age on every result. |

P0 denotes a release criterion for a new assisted-change workflow. The mixed-language publication risk is a code finding. No publication was attempted.

## 1. Follow one edit across chats

[Replay results](replay.json) come from actual HTTP requests with the Open WebUI chat header and real local Git workspaces.

| Action | Result |
| --- | --- |
| A creates a checkout and writes v1. A creates a continuation linked to it. | File exists and has a SHA-256 revision. |
| B attaches and retrieves that continuation. | Attached, with the original ID in workspaces. |
| List from A, B and a request without a chat header. | Visible only in A. Direct B read returned HTTP 400, no workspace. |
| A saves v2, then submits a draft based on v1. | 409 with the old revision. Without the guard the stale draft replaces v2. |
| A creates a second checkout via global_context_call in billing. B reads through the same project. | Exact bytes and revision matched. This did not migrate the first checkout. |

The distinction is ownership. [access.js](../../lib/access.js#L34) chooses an explicit story, forwarded chat, alternate chat, MCP session or default, subject to token binding. [server.js](../../server.js#L133) also passes a session for chat features. The two values need not coincide. Compose enables forwarded headers, but a separate registration or a browser page may omit them. Header loss can move work into a shared default within the same principal. An Open WebUI user and a dt principal are not necessarily one-to-one. Inspect actual credential mapping before relying on project privacy.

| Term exposed today | Actual lifetime and action | Proposed label |
| --- | --- | --- |
| Chat / story | Checkout lookup and ordinary context files use this scope. Same story can reconnect. | This chat |
| context_* | Evidence folder, notes, saved calls and links. A file write here does not patch Git. | Notes |
| continuation_* | Principal-owned task, per-story attachment and canonical memory. A linked ID does not convey access. | Saved task |
| global_context_* | Private to the dt principal across chats. Explicit wrapper or code(global_context=…) selects the project story. | My project |
| project_context_* | Shared, versioned knowledge with admin publication. | Team knowledge |
| task_run_* | Worker uses its own task story and writer lease. The task editor bridge checks access. | Running task |
| Native Compact | Changes conversation history in the model window. It cannot grant access or restore an unrecorded write. | Chat summary |

See [continuation](../../lib/continuation.js#L69), [project bridge](../../lib/global-context.js#L13), [task adoption](../../lib/task-harness.js#L150), [task editor](../../lib/task-harness.js#L565), [chat compaction](../../docs/chat-context.md). Workbench also intersects linked IDs with visible workspaces in [workbench-explorer](../../lib/workbench-explorer.js#L84). A missing link in that UI can hide the distinction between absent and inaccessible.

### Proposed binding contract

1. On first entry, restore the authorized selection for this principal and story. Display environment, project/task, repo, branch, checkout, base, dirty files, writer and last verified action. If multiple checkouts match, require a selection. Allow searching without a checkout.
2. Store one opaque binding per active selection, revisioned and resolved server-side. Keep source scope, checkout identity and write authority separate from the task's list of references. Recheck current grants, membership, token binding, environment and lease for every operation and job poll. Never infer ownership from a model-supplied ID or silently merge stories.
3. For an unresolved chat-local link, offer return to the owning chat or an explicit reviewed copy of its patch into a project checkout when authorized. Preserve untracked files, base and conflicts. Keep the original intact. For a task-owned workspace use the existing editor bridge. For a private project route through the existing global bridge. Report the effective destination on every read.
4. Save using binding revision, file revision or explicit create, and request ID. Serialize the revision check and mutation per checkout, including editor, compiler fixes and tests. Validate all file preconditions before multi-file effects. Persist final revision after fixes, patch digest, path, byte count and status. Reconcile timeouts against the receipt before retrying. Invalidate evidence tied to the old tree. Show “draft”, “saved in checkout”, “verified” and “published” separately.
5. On reconnect or compaction, hydrate a short server-generated state block with the last receipt, open gaps, test job and one legal next action. An absent binding on a write must produce a recoverable selection screen. Keep the explicit low-level API for existing clients during rollout.

[workspace_write](../../lib/tools-code.js#L193) supports expected_revision and re-reads after compile. [Workbench save](../../web/workbench-explorer.js#L93) already sends the guard. [workspace.js](../../lib/workspace.js#L183) permits omission. [test_run](../../lib/testrun.js#L261) maps pending edits to sequential writes without a revision. A later error can leave earlier changes. The test job and save must not be presented as one atomic success. In the harness, pre/post tree comparison also means a test that writes files can require a second, read-only rerun for proof.

## 2. Make discovery answer a change question

### Measured surface

The clean replay exported 342 operations in all, 120 in direct (157,464 serialized characters), 71 in develop, five in lean-find and four in semantic-read. The mock setup added a starter tool. These are schema inventory sizes, **not prompt tokens**. [Managed WebUI](../../lib/webui.js#L78) selects six core dt tools at 32K or less plus optional native context actions. Its larger starting set includes code_search, workspace_write and test_run, while graph and coverage tools depend on discovery. The minimum configured window drives that shared choice. [Profiles](../../lib/tool-profiles.js) are discovery choices, separate from permissions. The direct profile exposes continuation get/find/briefing while attach is deferred. The four-tool semantic profile only reads retained evidence.

The [task harness](../../lib/task-harness.js#L16) is a stronger constraint. STARTER includes Bitbucket file reads and code search. READ includes pg_usage and low-level semantic search/query/trace, but omits impact, who_uses, data_trace, which_analyses_exist, what_happens_from and where_value_flows. Discovery filters to READ/WORK and guard enforces it. A better prompt cannot enable these tools. Exposing them requires scoped repository filtering, environment checks and retained-result ownership tests.

| Query to tool_search, limit 5 | Actual behavior | Desired lead |
| --- | --- | --- |
| resume my workspace | service_env_plan first, no workspace_list or continuation_find | Resolve selection, then list reachable choices |
| who consumes order_created | impact first, who_uses fifth in clean run and outside five with starters | Topic producer and consumer evidence |
| who uses sales.orders | pg_usage and who_uses first two | Preserve, ask DB when ambiguous |
| who calls this method | code_search, code_symbols, code_read before semantic_query. No impact | Resolve overload, then incoming graph edges |
| trace order total to kafka | Three Kafka operations before data_trace | Trace the field to a serializer and emit site |
| changed branch coverage | workspace_coverage first, then bitbucket_pr and code | Show missing branches with exact rerun |
| what happens from checkout | what_happens_from first | Preserve, preflight retained revision |

The [ranking rules](../../lib/tool-search.js#L12) favor specific phrases. Separate content resolution from capability search. Rank by intent, selected object type and evidence availability, then lexical terms. Include paraphrases, typo variants and enabled-plugin permutations in regression tests. Discovery should return one prepared call and at most two alternatives with reasons.

### Actual graph walk

[Captured trace](trace.json) used four indexed passports, four mock Kafka topics and no live database. No source body reads were needed to find both topic users.

- find resolved order_created, its AVRO v3 schema and services. who_uses named order-service at OrderPublisher.java:12 and payment-service at PaymentListener.java:5.
- impact returned traversalComplete=true, complete=false, six gaps, services=[] and both methods in nearest. The counts summarize different projections. An empty service-node list does not negate method ownership. Some gaps referenced another repo. Separate path blockers from index-wide diagnostics.
- The [fixture publisher](../../test/fixtures/order-service/src/main/java/com/acme/order/OrderPublisher.java#L12) sends a literal payload. Seeing total in the schema does not establish a path from sales.orders.total to this event. A targeted source read here answers a precise unresolved question. Co-occurring sends do not prove execution order or downstream effects.
- pg_usage returned six code edges for sales.orders, including entity, migration owner, two reads, repository and write. The sample has db=null and not_in_db=true. Without the database catalog this is code evidence only. Resolve the database and inspect function bodies, triggers, views, FKs, column readers and writers before migration. Kafka group lag or sampled messages are separate runtime observations.
- which_analyses_exist returned zero. Do not retry the same empty query, invent predicates or present static reachability as execution. [impact.js](../../lib/impact.js#L7) can preselect repositories using text hits and two caller expansions, capped at 24 in its scoped path. A finished walk is bounded even when no frontier remains.

### Proposed single investigation

Implement one bounded read projection shared by OpenAPI, MCP, Workbench and task runs. Reuse existing indexes. Preserve the underlying tools for exploration.

| Stage | Reuse | Output and stop condition |
| --- | --- | --- |
| Resolve | find, catalog_search, code_symbols, passport, workspace metadata | Canonical DB/object or repo, signature and revision. Stop on multiple viable targets. |
| Bound | who_uses, pg_usage, impact, data_readers/writers, data_trace | Incoming callers, entry points, outbound calls, SQL effects, Kafka producers/consumers, affected tests. Label inferred, declared and observed edges. |
| Explain | which_analyses_exist, what_happens_from, where_value_flows, semantic_query/trace | Match analysis by repository and source fingerprint. Show branch predicates, false/exception exits, loops, dispatch uncertainty and value transformations separately. For stale or unsupported analysis offer an explicit indexing action or bounded fallback. |
| Verify | test_context, test selection, workspace_coverage_plan, test_run, workspace_coverage | Bind each material path to an assertion, observed execution or explicit gap. Emit one next check and one retained evidence link. |

Keep a compact summary under a proposed 1,200 model tokens. Return top three risks, short source anchors, source revisions, missing evidence, cuts and a cursor. Preserve full facts in an owned result. Stable short references should be rendered as links by the UI. Never require the model to transcribe graph IDs. Compare the deployed SHA, cached SHA and dirty tree separately. A dirty checkout invalidates matching claims for affected paths. Don't silently run Joern on every turn. Diff candidate against base for removed uses, changed guards and new exits, then refresh only affected projections where supported.

For a proposed removal, the decision should read “One known consumer, payment-service. Caller coverage incomplete. Inspect PaymentListener before removal.” For a proposed payload change, require a value path or explicitly identify the missing serializer. For a proposed guard edit, request true, false and exception cases with expected outcomes. Keep speculative proposals labeled as drafts when material boundaries are unresolved.

## 3. What small models get wrong

[Six recorded responses](model.jsonl) from local Qwen3.5 2B Q8_0, thinking off, temperature 0, seed 42, 4K context, 120 output tokens. Each pair used manually shortened or rewritten fixture evidence. No tools were available. This tests interpretation only, with one run per prompt. The brief includes additional guidance, so this is not a controlled performance comparison.

| Question | Raw excerpt | Guided excerpt | Engineering implication |
| --- | --- | --- | --- |
| Remove order_created? | Said no consumers because services was empty, despite the named consumer. | Named payment-service and incomplete coverage. | Resolve conflicting projections before generation. |
| Ready with a missed branch? | Identified paid=false but accepted manual checking as sufficient. | Blocked readiness but lost the concrete input. | Return verdict and specific missing case as separate fields. |
| Read in existing billing checkout? | Called workspace_read directly. | Still omitted global_context_call despite an explicit example. | Bind server-side. Do not rely on copying nested calls. |

The repository's [earlier Qwen 4B evaluation](../../docs/code-joern-reliability.md) reports 33/51 for a code-mode cohort and 51/51 for a later four-question-tool cohort. Different iterations, reused cases and retained analyses limit transfer. These results support testing narrow native actions. They do not measure chat handoffs, missing indexes or editing behavior.

For an opt-in small-model profile, offer six intents initially — resume, locate, explain impact, prepare edit, verify and read evidence. Generate the available operations from current state. Only offer apply after a pinned draft exists. Keep raw tools reachable by explicit expansion. Avoid presenting a JavaScript programming task just to select a project. Always return a machine-readable state, one useful next action with filled arguments and a plain-language outcome. Stop repeated identical searches and explain which input is missing.

## 4. Turn test evidence into a decision

[Real Maven/JaCoCo output](coverage.json) from [the live fixture](../../test/lombok-coverage.live.test.js). The separate Gradle case also passed.

| State | Changed executable lines | What the developer should see |
| --- | --- | --- |
| Initial passing test | 1/2, complete=true, fullyCovered=false | Standard pricing return at Quote.java:13 missed. Assert total(false) equals 25 for subtotal 20 and surcharge 5. |
| Added assertion | 2/2, fullyCovered=true | Both changed returns ran. Negative and zero totals are still separate behavior questions. |
| Source changed again | Historical 100%, stale=true, complete=false | Expired. Rerun against the edited tree. Hide the old percentage from the main verdict. |

The unchanged if line produced no changed branch denominator. branchPercent was null. The synthetic 2B branch example is a different case. Even a covered line can lack a useful assertion. Link the behavior contract, test name and expected output separately from JaCoCo counters. Use differential or mutation checks for high-risk predicates.

**Publication mismatch.** [Candidate creation](../../lib/workspace-publication.js#L7) computes a Git tree and paths against HEAD. [The harness](../../lib/task-harness.js#L360) records pre/post equality, passing counts and coverage. Its production check includes JS/TS, Java, Kotlin and Groovy with path exclusions. [Coverage planning](../../lib/workspace-coverage.js#L12) measures only conventional JVM production roots. The replay changed Price.java and ui.ts. Only Price.java entered the plan. There is no visible equality check between the full production path set and measured paths in publishCode. This can both overblock unsupported changes and understate gaps in a mixed tree. The tool also accepts a separate coverage_base. A green report relative to another base should never silently approve the requested diff. The interactive workspace_push route has a separate contract.

Proposed verification order:

1. Freeze candidate HEAD, intended base, full tree, target and actual test selection. Classify every added, modified, deleted and renamed path, including migrations, resources, generated files and nonstandard source roots. Treat classification gaps as unknown.
2. Run focused tests first. Show why tests were selected or widened. For production edits request coverage automatically when supported. Keep cheap compile and exploratory tests available without a readiness claim.
3. Join path-level report identities against the full candidate manifest. Reject stale, mismatched base/tree, unknown mapping and missed executable lines or branches for automated approval. Distinguish unsupported, deletion-only and no executable change. Route these to a defined alternate check or explicit human review. Add JS/TS coverage only with source-map validation.
4. Emit one next test per risky exit. For SQL require migration and reader compatibility checks. For Kafka require serializer/schema and consumer compatibility, null/error handling, retry and duplicate delivery where relevant. Report unobserved runtime edges. A successful build alone cannot close those questions.
5. For publication recheck tree, grants, branch and evidence immediately before the effect. Compare the candidate in the report to the actual published tree. Keep “ready for review” distinct from permission to publish.

## 5. The interface should start with the developer's work

Headless Chromium with demo services loaded and no prior contexts. Counts include rendered controls below the fold and exclude hidden elements. They measure surface area, not usability scores.

| Route | Rendered links and form controls at 1280px | First obstacle | Specific change |
| --- | ---: | --- | --- |
| /workbench | 44 | Empty contexts despite four passports. Task scope collapsed, “Session only” visible. Goals hidden. | Fill the center with recent reachable work and a combined service/topic/table/symbol search. Make notes retention independent of checkout status. |
| /admin | 65 | Investigation and operator configuration coexist. | Keep an operator destination. Preserve deep links and return to the selected task. |
| /studio | 30 | A continuation form exposes action names and multiple unrelated workflows. | Move specialist flows under the current task. Show prerequisites in user language. |
| /tasks | 27 | Worker research and change modes resemble ordinary task creation. | Label as background work. Show writer lease, stop/resume and the last durable checkpoint. |
| /editor | 15 | “Open a file” competes with an empty workspace selector and workspace_open guidance. | One action to select or create an eligible checkout. Restore task and show the actual destination above Save. |

At 390×844 Workbench had no horizontal overflow, but expanding the goal list put the first action around y=838. Keep the primary action in the initial viewport. Preserve the existing search labels, pressed states and revision-protected draft flow. Fix skipped heading levels. [Explorer controls](../../web/workbench-explorer.js#L79) already expose test, coverage and gaps after workspace selection.

**Recommended layout.** Use Workbench as the front door. Pin a compact scope strip and “Switch” action. Default center shows the current question, affected services and blocking gaps. A side panel opens a cited source range, predicate or test failure. Bottom actions follow the workflow from inspect to draft, apply and verify. Keep full graph and raw JSON behind evidence links. On mobile stack the next action above expandable details. Open WebUI embeds should show the same state and open a short-lived authenticated handoff that revalidates the target. No credentials in URLs. A browser without the current chat header must explicitly reconnect instead of silently falling back to default.

**Walkthrough.** In [the prototype](index.html), pick the billing project and simulate a verified save. Switch to Trace usage, inspect the consumer and graph gaps. In Verify tests replay the added assertion, then a later edit. The cases are independent. The prototype performs no network or Git actions.

## 6. Delivery plan and release tests

| Sequence | Work package and module owners | Minimum exit test |
| --- | --- | --- |
| 0 · Baseline | Transport and UX. Instrument scope source, operation, outcome, graph use, source reads before first boundary, stale reports and unverified claims. | Replay today's failures. Record hashed identities and counts only. No raw prompts, source, tokens or payloads in metrics. |
| 1 · Continuity | Access, continuation, global-context, workspace, testrun and Workbench. Build the resolver, guarded write and receipt first. | A→B, reconnect, restart, compact, missing headers, two checkouts, wrong principal, token revocation, concurrent editor, interrupted save and partial multi-file failure. Zero silent reroutes or stale overwrites. |
| 2 · Proof integrity, parallel with 1 | Workspace coverage, publication and task harness. Unify candidate manifest and base. | Tests for JVM-only, JS-only, mixed, TSX, deletion, rename, nonstandard paths, changed tests, alternate base and stale evidence. No unsupported file credited. |
| 3 · Discovery | Impact, passport, semantic tools, tool search and harness. Ship read-only investigation with provenance and a narrow profile. | Fixture must name both order_created users, preserve unresolved gaps, reject fabricated field flow and distinguish ambiguous DB, overload and stale SHA. Compare results with and without repository scoping. |
| 4 · UI and chat | Workbench, editor, OpenAPI embeds and recovery prompt. Reuse the same binding and verification objects. | A novice can resume, find a consumer, review a patch and explain a stale result without typing a tool name. Browser, keyboard and 390px checks. |
| 5 · Pilot | Evaluation and operations. Feature flags per profile for resolver, graph projection and readiness. | Shadow decisions against existing behavior, then opt in one team. Roll back presentation independently, retain receipts and original checkout locations. Never relax grants or proof gates on rollback. |

Proposed pilot, not measured targets — 30 unseen issues across Kafka, SQL, HTTP, libraries and mixed edits, three seeds per model, current managed profile versus candidate with matched tools, window and call budget. Run on 2B, 4B and the team's normal model. Include missing indexes, conflicting summaries, two chats, same-name branches, limited grants and interruptions. Independently grade first correct action, critical edge recall, false “safe” claims, pre-boundary file reads, model tokens, p95 latency, revision-matched writes and asserted missing paths. Preserve failed transcripts privately. Require zero unauthorized writes or false ready verdicts, ≥90% critical edge recall and ≥50% fewer median pre-boundary source reads with no loss of correctness. Reject improvements achieved by refusing every task. Measure completed tasks separately.

**Lowest-cost first PR.** Add a read-only selection summary and regression tests derived from replay.js. Render unavailable linked IDs with a recovery action. Do not migrate data. Next, make the guarded write the only assisted save path. Proof integrity can ship independently. Delay new graph infrastructure until measured gaps remain after the current data is joined.

## Reproduce

From the repository root with Node 22+, Git and npm dependencies installed:

```sh
node demo/developer-review/replay.js
# Optional, with the local qwen3.5:2b model already served by Ollama
node demo/developer-review/model.js
# Optional, against an already populated local demo, default port 4800
node demo/developer-review/trace.js 4800
# Optional, with Maven, Gradle and a JDK
DT_TEST_MAVEN="$(command -v mvn)" DT_TEST_GRADLE="$(command -v gradle)" \
  node --test test/lombok-coverage.live.test.js
```

The updated replay uses a disposable home and loopback server and asserts the new safeguards. The model probe sends only its fixed example text to loopback. The trace reads demo indexes and may retain normal dt result views. [Coverage demo](../change-coverage/README.md) explains how to retain full JVM reports.

### Original review verification boundary

Node 24.22.0, JDK 24, Maven 3.9.11, Gradle 9.2.0. Across targeted runs, 484 tests passed, zero failed. One initially skipped task browser test passed when enabled. The pinned TLC check remained skipped. These were selected suites, not a full repository run. The browser test used the repository's local harness demo. No changes were published externally.

- 344 passes across non-live test filenames matching context, workbench, studio, coverage, impact, semantic, workspace-, continuation, lineage, codegraph or flows.
- 82 passes across task-harness, kafka, passport and pgindex, plus one browser pass with DT_TEST_BROWSER=1.
- 55 passes across code-*, model discovery, repo-model, test selection inputs, tool discovery, tool I/O evaluation and trace discovery.
- Two live JVM coverage passes. Separately, the offline prototype's eight states were exercised at both 1280px and 390px.

Docker Desktop's engine was unreachable. The isolated demo used demo/mock.js, four service passports, mock Kafka and Consul, real local Git and dt HTTP. The Elasticsearch mock returned 404 for the settings request during sync. There was no live PostgreSQL, actual Kafka broker, fresh Joern parse or complete Open WebUI installation in this run. The Open WebUI boundary was exercised with forwarded headers. The original deployed chat failure could also involve headers, permissions, a model skipping a call, or a stale result. Capture one failing session's redacted call sequence before attributing production frequency to any single cause.
