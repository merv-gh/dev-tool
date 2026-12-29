# Logic models, simulation and TLA+

Open **Admin → Developer studio → Check logic & assumptions**. Prepare the diff
or workflow example, review the inputs and run it. Every result includes an
interactive state graph, retained paths/counterexamples, explicit assumptions,
coverage choices and portable `LogicModel.tla` / `LogicModel.cfg` exports.

`logic_model` supports `templates`, `save`, `get`, `list`, `run`, `export` and
`diagnostics`. Definitions are private to the current user/task and use revision
checks before replacement. Example:

```json
{"action":"run","template":"workflow-continuation","mode":"simulate","seed":42,"steps":30,"traces":10,"coverage":true}
```

A model has `version:1`, `title`, `initial`, `states:[{id,label?,terminal?}]`,
`transitions:[{id,from,to,label?,assumption?,source?}]`, optional `forbidden`,
`assumptions`, and `observations` naming declared transition IDs. Data is JSON;
no expressions, shell commands or JavaScript execute from definitions. Limits:
400 states, 1,200 transitions, 256 KiB, 100 traces and 1,000 steps per trace.

- **Check** explores every reachable state in the finite declared graph. It
  reports forbidden states and nonterminal states with no outgoing transition.
- **Simulate** samples reproducible seeded graph walks. Sampling cannot establish
  that every behavior is safe. The UI lets you inspect one retained path.
- **Coverage** counts declared transitions explored; turn it off with
  `coverage:false`. The source-observation overlay is a separate caller-supplied
  mapping, not independently verified test coverage.

The diff example records 50 real `lib/diff.js` runs: 49 input pairs over a small
alphabet and one matrix-budget fallback. Each concrete result reconstructs its
before/after inputs. The graph merges those decision paths and abstracts cursor
positions and LCS values; a sampled walk can combine decisions impossible for a
single concrete input. It does not prove the algorithm for arbitrary inputs.

The workflow example models start, parallel-work abstraction, wait, resume,
cancel and interrupted effects. An uncertain effect stops for explicit
resolution. Add a transition from `interrupted` to forbidden `replayed` to see a
counterexample. The revision-publication example similarly demonstrates a lost
update if a stale writer bypasses comparison.

## Optional real TLC execution

The exported TLA+ specification uses `pc` and the last transition, named actions,
terminal stuttering, `TypeOK` and `Safe` invariants. TLC checks safety/deadlocks of
this finite abstraction; it does not prove equivalence to the source code or
liveness. TLC's checking and seeded simulation modes and optional action
coverage are documented in the [official TLC guide](https://www.docs.tlapl.us/using:tlc:start).

Run the explicit installer to obtain the pinned upstream TLA+ Tools 1.7.4 jar:

```sh
node dev/setup-tlc.js
```

It verifies a pinned SHA256 before installation. Configure `formal.tlcJar` and
`formal.tlcSha256`, or `DT_TLC_JAR` and `DT_TLC_SHA256`; Java must be installed.
The runtime never downloads a checker automatically. `engine:"tlc"` runs the
same exported model with a 256 MiB JVM heap, one worker, a bounded timeout and
1 MiB output budget. It retains checker output and exit status. Cancellation
stops the child process. TLC action counts remain in checker output; the graph
simulation overlay uses this tool's generator, which differs from TLC's.

Arbitrary user-supplied TLA+ text is an export/edit artifact, not executed by this
tool. This avoids importing external Java override modules into the server.
Use a separate trusted checker environment for unrestricted specifications.

## Explain a feature path

Choose `tla_path` to explain one process in order. The shortest example is
`{"demo":true}`. Open WebUI shows the result inline. In MCP or the CLI, follow
the returned `view` link. The `semantic-read` profile includes this tool.
A model can copy the link and summarize the effects without writing TLA+.

For a proposed flow, send an ordered list. No state IDs or edges are needed.

```json
{
  "title": "Reserve an order",
  "steps": [
    "orders.api | Validate cart",
    "orders.domain | Compute quantity",
    "service: inventory.reserve",
    "orders.store | Map reservation",
    "postgres: INSERT sales.orders",
    "orders.events | Build OrderPlaced",
    "kafka: Publish orders.placed",
    "Return 201"
  ]
}
```

Prefix external calls with `service:`, `postgres:` or `kafka:`. Everything else
is code. Use `package | code` to name a package. A call ends the current code
group. Returning to a package later starts a new run, so no steps move. Repeated
and adjacent calls remain separate. A declared path accepts 2,048 steps
of up to 16,384 characters each and a title of up to 512 characters.
The default request limit is 2 MiB. Keep a combined path under 5 MiB of
parsed step data. The separate limits on editable logic models still apply.

For a long list, send the first batch with `steps`, then send the next batch
with the `appendId` from the last response in the same chat.

```json
{"append_to":"<previous appendId>","steps":["postgres: save order","Return 201"]}
```

Each response gives a new diagram and ID. Earlier diagrams remain unchanged.
Use a list of strings. A JSON-encoded list is accepted for clients that
serialize arrays twice. This mode works without Joern.

For incoming data, use `kafka: consume` or `postgres: read`. This example opens
directly in the side effects view.

```json
{
  "lens": "effects",
  "steps": [
    "kafka: consume orders.paid",
    "postgres: read ship.d_carriers",
    "shipping | Choose carrier",
    "postgres: INSERT ship.shipments",
    "kafka: publish shipments.created"
  ]
}
```

Arrows show the direction of the data transfer. The first two point toward
Entry. Writes, publishes and service calls point outward. `postgres: SELECT ...`
also means a read. For a complex read query, use an explicit `db-read:` or
`postgres-read:` prefix. `kafka-consume:` accepts just a topic name.
The map edges and TLA+ actions always follow execution order.

For source evidence, reuse a retained Joern analysis or an `entry_exits` job.

```sh
node cli.js tool tla_path '{"analysis":"<id>","entry":"submit"}'
node cli.js tool tla_path '{"job":"<job-id>","path":2}'
```

Use `revisionSet` instead of `analysis` for pinned service and library revisions.
Follow `next` while the job runs. Path numbers match the one-based order in
`entry_exits`. By default the first complete candidate with the most external
call sites wins. If every path is incomplete, the view marks the selected path
incomplete. The compact response lists up to 12 effect sites. The view retains
the entire selected path, including predicates, source locations and SQL when
available. Package names here come from source folders. One SQL site can name
several targets without implying an order among them. Method-only and unplaced
effects are listed separately. The [entry traversal bounds](../README.md#trace-an-entrypoint-to-its-exits)
apply, with a maximum of 399 grouped actions.

On Joern paths, a Kafka listener receives a record at the selected entry.
Calling the same method inside another path does not imply a second delivery.
Database reads point toward Entry at the actual read site. A site with both
read and write evidence has opposing arrows in a single row. The downloaded
path JSON records `direction` as `in`, `out` or `both` on each effect group.

Click a node or use the keyboard-accessible outline to open a group, then
toggle individual packages. **Fit path** returns to the overview. Under
**TLA+ specification and action mapping**, download the module, TLC config or
full JSON. Each Step advances the program counter by one group or effect site.
Expanding a group only changes the diagram. The module models the selected
order, assumes its branch choices and ends in terminal stuttering. It cannot
establish branch feasibility, remote execution, message delivery or database
persistence. For alternative transitions and explicit safety conditions use
`logic_model`.

Run `node --test test/tla-path.test.js` for the registry, traversal and model
tests. With the pinned checker configured, the demo test also runs TLC.
Run `node dev/check-tla-path-browser.js` with Playwright Chromium installed to
exercise the OpenAPI response in a sandboxed iframe. Optional first and second
arguments save collapsed and expanded PNGs. A third file path saves the standalone HTML demo.

### Follow a branch through code

Use **Play** to follow a possible path. **Back**, **Next**, the arrow keys
and the scrubber select individual occurrences, including repeated calls.
Space toggles playback when the document has focus. Select a different
branch to jump to the first divergence and compare the external calls.
The displayed code, assumptions, TLA+ module and JSON download follow the
selected path. The coverage check always uses the entire retained report.

| Initial `lens` | What the view shows |
|---|---|
| `control` (default) | Groups between external calls, guards and assumed outcomes. On paths longer than 25 steps playback skips the interior of folded groups. Expand a group to play every statement. |
| `data` | Select a parameter, write or output field to trace producers and consumers. Solid edges are Joern links or callee returns. Dashed edges are hints from parameter names, expressions, bindings and field syntax. Select a step for the evidence labels. |
| `effects` | One row per mapped call site, with separate service, database and Kafka lanes. Playback visits the calls in path order. Select a row to inspect the code and retained SQL. |
| `map` | Pan and zoom on the ECS canvas. Open a node or package in the outline to inspect its contents. |

The order demo has illustrative data links. A list of free-form steps supplies
order only. On a Joern path the data view uses occurrence offsets within that
path. It retains up to 4,096 links per path and reports omissions. Additional
paths are embedded within a 3 MiB preview budget. For omitted alternatives
request a specific `job` and `path`. Incomplete paths and unresolved calls are
possible. An unresolved Kafka topic remains an expression. A call to a
repository does not establish a commit, and a send does not prove delivery.

### Run the shipping example

With `DT_SEMANTIC_LIVE_URL` and `DT_SEMANTIC_LIVE_TOKEN` set for a Joern worker,
run `node dev/tla-path-examples.js` to generate offline pages under
`work/real-flows/` for the shipping fixture's `changeStatus` and `createFor`.
Select the SENT branch of [ShipmentService](../test/fixtures/shipping-service/src/main/java/com/acme/ship/ShipmentService.java).
It calls the publisher before saving the shipment. Compare the already
delivered branch, which throws before the publish and save.

Set `DT_TEST_MAVEN` to a Maven executable to generate two more pages with
JaCoCo. This requires the fixture's dependencies and JaCoCo in the local
Maven cache. The script uses a temporary checkout with the local dictionary
source and a synthetic base that omits the delivered guard and SENT branch.
The candidate restores the fixture's exact service implementation.
[ShipmentFlowTest](../dev/tla/ShipmentFlowTest.java) uses real service and
publisher code with a mock repository and Kafka template. It verifies call
order, payload and absence of calls on the other branches. The SENT test alone
covers two of four changed branches. All three tests cover four of four.
Configure the pinned TLC runner to check both verdicts.

To include the order and pricing pages, set `DT_FEATURE_DEMO` to
`$PWD/work/real-flows` and run
`node --test test/entry-exits.live.test.js test/feature-coverage.live.test.js`
with the same worker and Maven settings. Then run
`node dev/check-tla-examples.js` with Playwright Chromium to check all the
pages offline. Add `--video` with FFmpeg installed for a recorded walkthrough.

### Check feature coverage

Use the same checkout for the Git diff, Joern analysis and tests. For example,
after editing a workspace, run these calls with its ID in place of `<ws>`.
Wait for each job to finish and copy the revision set from `semantic_index`.

```sh
node cli.js tool semantic_index '{"repo":"work/<ws>","language":"java"}'
node cli.js tool test_run '{"workspace":"<ws>","mode":"build","tests":["PriceTest"],"coverage":true}'
node cli.js tool tla_path '{"workspace":"<ws>","revisionSet":"<set>","entry":"quote"}'
```

The last call reads the latest retained report. To pin one, use the
`coverage.id` from `test_run` as `report`. The comparison defaults to the
workspace base commit. For a custom comparison use the same commit in
`test_run.coverage_base` and `tla_path.base`. Reuse the flow map after another
test run with `{"workspace":"<ws>","job":"<job>","report":"<id>","path":2,"tlc":true}`.
Keep the workspace when switching paths. Refresh both the analysis and test
report after source edits.

**Gate on `coverage.ok === true`.** Let D contain each distinct added or
modified executable production JVM file and line in the diff, including new
untracked sources. Let P contain the source locations of steps on complete
retained entry paths, excluding synthetic entries and exits. Let I and B
contain the lines with all instructions and all branches covered by the same
JaCoCo run. A line with no branches meets B. The check is

```text
evidenceReady AND D ≠ ∅ AND D ⊆ (P ∩ I ∩ B)
```

- **satisfied** means the check holds. Changing the displayed path leaves D unchanged.
- **violated** gives `coverage.firstGap` with a source location, path numbers
  and failed conditions. A tested change outside the selected entry still fails.
- **inconclusive** blocks approval for stale or missing evidence, failed tests,
  unknown mappings, empty changes, deleted files or deletion-only hunks,
  manual review items and truncated or incomplete traversal. Review `blockers`.
  The check compares the base, workspace, source and test fingerprints, Joern
  source digest and retained changed files. Unmeasured lines get no credit.

Open the coverage summary to see the line numbers and counts across paths.
Download `FeatureCoverage.tla`, `FeatureCoverage.cfg` and `Path.json`.
Each TLA+ initial state checks one numbered line. State zero checks evidence
and prevents an empty diff passing by default. Look up a counterexample's
`obligation` in `coverage.rows` by `id`. Set `tlc:true` for the pinned TLC
runner or run the exported pair with TLC. Without that option the tool
evaluates the same finite condition locally.

Joern supplies possible control flow. JaCoCo aggregates hits across tests.
Even a satisfied check cannot establish a single end-to-end execution,
assertion quality, Kafka delivery, remote responses or database persistence.
Use behavior checks for expected effects. Unchanged code lies outside D.

**Reproduce the two-branch demo** with a configured Joern worker
(`DT_SEMANTIC_LIVE_URL`, `DT_SEMANTIC_LIVE_TOKEN`), `DT_TEST_MAVEN` pointing
to Maven and cached fixture and JaCoCo dependencies. Configure the pinned TLC
jar and digest to check both results with TLC.

```sh
DT_FEATURE_DEMO="$PWD/work/feature-coverage" node --test test/feature-coverage.live.test.js
```

Open `partial.html` for the positive case alone (1/3 changed lines fully
covered, 1/2 branches) and `covered.html` for both cases (3/3 lines, 2/2
branches). The test also edits the source and rejects the stale result.
