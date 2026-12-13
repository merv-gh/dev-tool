# Hidden effects of an order change

Open [Workbench on desktop](effects-desktop.png) or [mobile](effects-mobile.png). Select a checkout, check **Trace the selected checkout and its libraries**, enter `Orders#place` and click **Trace usage**. For an indexed service without a checkout use `change_investigate` with `repos` set to the service index. Narrow to one host if a shared publisher uses configuration placeholders.

The [service method](../../test/fixtures/spring-effects/src/main/java/shop/Orders.java) appears to validate and return a string. The [starter aspect](../../test/fixtures/spring-effects/src/main/java/starter/OrderAspect.java) matches its annotation and passes the return value to a [shared audit client](../../test/fixtures/spring-effects/src/main/java/shared/Audit.java). The model and the UI both get the chain, conditional advice phase and source locations.

| Boundary | Static candidate | Live observation |
| --- | --- | --- |
| Postgres | Write to audit_log | The temporary table contained one order ID, external |
| Kafka | Produce to orders.audit | The embedded broker returned one record with value external |
| HTTP | POST /record, dynamic base URL | The loopback server received one POST with body external |

The [runtime test](../../test/fixtures/spring-effects/src/test/java/shop/EffectsTest.java) explicitly installs the aspect on a Spring proxy. A same-class self-call returns internal, a blank input throws, and a successful external invocation returns external. Only the last value reaches the three observers. These results apply to this fixture and this proxy configuration. Check actual bean registration, starter conditions, active profiles and proxy boundaries in the service before claiming the same behavior.

## Repeat the checks

From the repository root, with dependencies installed, run

```sh
node demo/developer-review/spring.js
# Optional, with local Ollama
node demo/developer-review/spring.js --ollama
node --test test/change-effects.test.js test/flows.test.js
DT_TEST_BROWSER=1 node --test test/developer-workflow-ui.test.js
# Supply a scratch PostgreSQL URL with a username, password and explicit port
DT_TEST_MAVEN="$(command -v mvn)" DT_TEST_PG_URL="$SCRATCH_PG_URL" \
  node --test test/spring-effects.live.test.js
```

The demo builds three disposable source indexes and pins the starter and shared module to the service. The browser case puts the same sources in a private project checkout. The live test compiles those classes in a single Maven project and starts its own embedded KRaft broker and HTTP server. The separate [Bitbucket fixture](../../test/flows.test.js) covers actual multi-module resolution, interface dispatch from a starter into an application, a newer library revision, Spring Data repository writes and publisher configuration.

## Interpretation and limits

- Supported advice candidates include annotation and within matches, a subset of execution signatures and local named pointcuts. Unsupported expressions, search cuts, unresolved methods and dynamic destinations can produce gaps. Refresh old indexes to pick up typed Kafka receivers. Reopen or refresh library indexes when dependency versions change.
- A path is a possible call chain. It does not prove a specific field reaches a sink. Matching a REST path does not identify a deployed service. A missing effect does not establish safety. The graph does not implement full AspectJ weaving, XML registration, Spring condition evaluation, dynamic dispatch or arbitrary SpEL.
- For existing production Java and Kotlin files an autonomous change worker must call `change_investigate` with `workspace` and the exact source path as `target`. Wait for the result, inspect gaps, then edit with the current file revision. A single batch containing both the investigation and the edit is rejected. Re-investigate after source changes. The gate covers worker writes, deletes and inline test file edits. New files, test sources, interactive editor actions and other languages retain their existing rules.
- The gate checks evidence delivery and source identity. It cannot certify model understanding or proxy behavior. Generated slice tests warn about possible advice separately from their explicit bean wiring. Assert each effect and check negative cases in a proxy-enabled test.

## Small-model check

[Inspect the actual tool projection, gaps and Qwen answer](spring-result.json). This probe ran directly through Ollama with Qwen 3.5 2B, native tool calling and an 8192-token window. The first prompt version led to three unsuccessful proposals. Distinguishing repository search from checkout lookup yielded a valid call, but the model confused the annotated method with the advice. The final summary names each role and the literal HTTP route.

In the final run the model called `change_investigate` once with `target=Orders#place` and `repos=SHOP/orders`. It named all three outputs and described proxy interception after a successful return. It still called file locations destinations and hit the 240-token output limit. Use the structured target, route and where fields when reviewing effects. The generated prose is not proof of execution.

## Run checks on a clean repository

Call `workspace_resume` or `workspace_open`, then use `scenario_run` with just the workspace ID. If the result is running, poll with the returned job ID. No scenario package, test source, contract, dt plugin or build-file edit is required for supported Spring projects.

```json
{"workspace":"your-checkout-id"}
```

With a package, `scenario_run` continues to execute that specific contract. For a test run with explicit selection use `test_run` with `behavior=true` and `coverage=true`. The automatic scenario path requires permission for both scenario_run and test_run.

### How automatic checks work

1. Prepare the checkout graph, resolve pinned libraries and wait for configured Java semantic analysis. Inspect changed production files, or the conventional JVM source tree on a clean branch. Follow callers back into application services. Select public instance methods and Spring advice.
2. Materialize Git HEAD and the candidate tree in separate temporary directories. Add a generic JUnit observer and its test dependencies to those copies. The project keeps its original source and build files.
3. Exercise the same entry points with representative populated and blank or zero inputs. A Spring application context wires beans, proxies and local clients. Kafka uses an embedded broker. A PostgreSQL trigger records old and new row images in a fresh scratch database. RestTemplate requests go to a loopback recorder.
4. Require concrete positive evidence and explicit absence for each destination in HEAD. Compare each candidate action, return or exception, and complete ordered arrays after a 500 ms quiet period. Missing observers, baseline coverage gaps or unexpected effects block a pass. Raw reports are discarded with the temporary builds. The checks view names each destination.
5. The generated run provides regression evidence. A clean branch measures repeatability. Matching HEAD cannot establish the correctness of HEAD or approve an intentional behavior change. Use a reviewed contract for a new desired behavior. A pre-existing reviewed contract takes precedence and an edited one cannot replace the expected result in the same patch.

The [clean test](../../test/automatic-behavior.live.test.js) removes all test dependencies, adapters and test sources. It starts with a production-only project, tests a behavior-preserving edit, enables unintended advice and changes a Kafka payload.

```sh
# DT_TEST_PG_URL points at a dedicated, disposable PostgreSQL cluster.
DT_TEST_MAVEN="$(command -v mvn)" node --test test/automatic-behavior.live.test.js
```

### A clean multi-module example

The [reactor](../../test/fixtures/spring-reactor) contains only production files. Its application depends on an internal starter that imports a conditional configuration through Boot metadata. The starter selects a qualified status bean and creates an aspect. After a successful call to `Orders.place`, the shared library reads a permission, changes an existing order, serializes an event and calls a ledger.

Run the [live regression test](../../test/automatic-reactor.live.test.js) with a disposable PostgreSQL cluster and a populated Maven cache for Boot 3.3.5. The test uses offline Maven.

```sh
DT_TEST_MAVEN="$(command -v mvn)" node --test test/automatic-reactor.live.test.js
```

| Case | Expected observation |
| --- | --- |
| Valid order through the Spring proxy | Approval read, status changes from `approved` to `sent`, binary event on `orders.audit`, POST to `ledger.invalid/record` captured on loopback |
| Blank input | Validation exception, no writes, messages or requests |
| Valid self-call | Returned order, no advice effects |
| Serializer changes first byte from `ff` to `fe` | Kafka mismatch even though both bytes decode to the same replacement character |
| Shared writer stores a different status | PostgreSQL mismatch |
| Equivalent expression in the shared writer | Matching effects and JaCoCo coverage for the changed line in the common module |

### Scope

The server needs Java 17+, working build dependencies and a dedicated `tests.pgUrl` or `DT_TEST_DB_URL` for PostgreSQL. The harness targets Spring 6, Spring Kafka 3 and JUnit Jupiter. A build may include multiple modules with one application under test. The probe selects up to 12 public methods with arguments. Inputs include scalars and small Java records. IllegalArgumentException is an observed validation outcome.

- **Spring Boot** projects with one indexed `@SpringBootApplication` start that class through `SpringApplication.run` for each case. This runs Boot configuration, component scanning, runners and application lifecycle events. Embedded web servers use ephemeral loopback ports. Standard Kafka listener auto-start is disabled to keep the broker observer independent. The probe invokes the Spring-managed service bean. Custom main-method code and HTTP dispatch through a controller are outside this check.
- **Other Spring projects** use an isolated annotation context. It registers selected components, application configuration and indexed internal starters found through `AutoConfiguration.imports` or legacy `spring.factories`. Spring handles bean methods, injection, qualifiers, property conditions and AOP. Plain projects without Boot or starter metadata can use unannotated collaborators and aspects. This fallback does not run the Boot startup sequence. Profiles, configuration ordering and custom infrastructure can change production behavior.
- **Kafka** uses an embedded broker and each revision's default application YAML or properties for producer key and value serializer classes. The consumer captures base64 bytes and ordered headers, preserving nulls and duplicates. Programmatic producer wiring, external schema registries and codecs requiring their own services need separate support.
- **PostgreSQL outside Boot** reconstructs simple column definitions and binds literal rows from `schema.sql`, `data.sql` and versioned Flyway SQL resources. For a simple update or delete with a single equality key, it can synthesize a row matching the generated input. Explicit insert columns can supply a text schema. Each case resets tables, seeds rows and clears fixture observations before invoking the method. The probe does not execute arbitrary migration scripts or reproduce production constraints, functions or triggers. Unsupported setup or missing positive observations block verification.
- **HTTP** routes injected RestTemplate calls to a loopback recorder with a 204 response.

The project executes under the configured build target's existing trust boundary. Disposable Git copies and injected clients do not sandbox arbitrary application or build code. Use an isolated build host without production credentials. The comparison covers only the chosen inputs, clients, resources and observed time interval.

## Optional reviewed contract for project-specific behavior

1. Check in a reviewed [contract](../../test/fixtures/spring-effects/src/test/resources/dt-effects.json) at `src/test/resources/dt-effects.json` and a [JUnit adapter](../../test/fixtures/spring-effects/src/test/java/shop/EffectsTest.java) before assigning the production change. The adapter class path must match its package. Run with an isolated broker, test database and request recorder. Restrict credentials to disposable resources.
2. Call `change_investigate` with the checkout and exact source path. When it returns `running`, repeat the original arguments with its job ID. Use the resulting graph to check earlier and newly introduced obligations. Each JVM change task forces behavior verification in `test_run`. In an interactive chat use the same path with `{"workspace":"…","tests":["shop.EffectsTest"],"mode":"build","behavior":true,"coverage":true}`. Poll a running test with its job ID. The test view reports failed obligations separately from JUnit failures.
3. For a packaged `scenario_run` with a test-run profile, include the adapter in the reviewed test selectors. The package's existing action and observation checks still apply. The adapter writes a separate behavior report. Scope discovery with profile `effectPaths` listing exact production JVM files. Without this field, project scenarios inspect all conventional JVM production sources. A focused interactive test uses changed JVM paths, falling back to all such sources on a clean tree.
4. Configure `passports.internalGroups` and Bitbucket read access. When a module cannot be found and the repo index is absent, preparation uses `catalog_sync` for Bitbucket. Repository resolution needs `code_index` permission. A fallback branch or conflicting transitive version blocks preparation. Configure the semantic worker for automatic Java indexing or set `joern: true` to require it. A disabled worker allows native analysis only when Joern is optional. Read `analysis.revisionSet` for subsequent semantic queries. The effect inventory comes from the native graph.

The contract names a JUnit method in `adapter` and contains ordered cases with unique IDs. For every discovered destination include at least one concrete positive and one empty negative. Each case must address every required destination. The adapter writes JSON to `DT_EFFECT_OUTPUT` with version 1, the current `DT_EFFECT_NONCE` as `nonce`, and observed `cases`. Each case records its ID, action input, return or exception, actual effects and measured `quietMs`. Collect the entire observation window, including repeated messages and unexpected requests. Explicit empty arrays mean the observer ran and found nothing. Use at least 250 ms and tune the interval for the application's retry and delivery behavior.

The coordinator compares exact arrays, including order and duplicates. Kafka entries include key and value. Database inserts, updates and deletes include operation and before/after row images with null on the absent side. HTTP entries include method, path and body. Include host when the graph resolves it. Use additional fields such as headers in both contract and observations when relevant. A report above 4 MiB fails. Raw observation files are removed after checking. Keep secrets out of test output.

This is project-test evidence. The coordinator trusts the reviewed adapter and build to capture real data and elapsed time. The nonce detects stale reports but cannot authenticate code in the tested process. Negative assertions cover the monitored resources during the measured interval. Unresolved destinations, unsupported pointcuts and truncated projections need review. The autonomous publication gate also checks the previous investigation, source and library pins, candidate tree, JUnit outcome and coverage. Interactive push retains its existing policy.

The live test first runs the correct service, then changes only the Kafka value, then restores it and activates advice on the self-call wrapper. Both faulty builds should have a passing observer method and a failed coordinator verdict.

## Boot migrations, registry and timings

The Boot probe creates a fresh PostgreSQL database and login for each case in each revision when database effects or standard migration resources are detected. Use a disposable cluster whose control account can create databases and roles. Boot runs the project’s own Flyway or Liquibase dependencies and changelogs before observation triggers are installed. Startup and migration writes are outside the action assertions. With a classpath schema.sql the probe enables SQL initialization on PostgreSQL.

Confluent serializers receive a private `mock://` registry URL. The Kafka broker transports real wire bytes. The coordinator compares registered subject versions and schema metadata as well as payload bytes. This detects schema changes even if two independent registries assign the same ID. The in-memory registry does not verify external registry authentication, compatibility policies or pre-existing remote schemas.

Inspect `behavior.runtime` and `behavior.timings.head` / `candidate`. Each has preparation and build/test wall time plus per-case startup, action and observation measurements. Action time is in microseconds, the other times are in milliseconds. Observation includes the quiet window. The fixture checks an indexed foreign key, check constraint, partial expression index and data-dependent inserts with both engines.

```sh
# Use a dedicated test cluster. Maven needs Central and the Confluent repository.
DT_TEST_MAVEN="$(command -v mvn)" node --test test/automatic-boot.live.test.js
```

Use a restricted build host with outbound production access blocked. Boot starts application code, including custom clients and startup hooks. The standard connection overrides cannot isolate arbitrary code.
