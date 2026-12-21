# Build typed method inputs with Joern

Use `test_inputs` to try a property against many argument combinations. The tool reads a retained Joern analysis, builds JSON data and leaves execution to your test harness.

## Start with a method name

Pick the analysis for the revision you want to test. If the list is empty, [configure Joern and run semantic_index](semantic-code.md). Reuse the same analysis ID throughout the test.

```sh
node cli.js tool which_analyses_exist '{}'
node cli.js tool test_inputs '{"analysis":"ID","method":"score","limit":32}'
```

If several methods match, copy the right `nodeId` from `candidates` and repeat the call with it. You can also pass the exact Joern `fullName` as `method`. Check the returned file, SHA, parameter order, `warnings` and `unresolved` before using the data.

Each row of `cases` holds the arguments for one invocation. Index zero of the array is the first declared parameter. Construct the receiver separately. For a method taking `boolean member, Set<String> tags`, setting `values` to `{"tags[]":["vip"]}` gives four cases.

```json
[[false,[]],[true,[]],[false,["vip"]],[true,["vip"]]]
```

## Control the input space

* **Types.** The Joern method supplies names, order and types. Java source access adds generic arguments and non-static fields from the same retained revision. The reader follows nested classes and records, skips inherited fields and stops cycles with a warning and a null. It never reads a newer checkout. Declaration parsing is best effort.
* **Boundaries.** A guard like `order.buyer.age < 18` adds 17, 18 and 19. Simple equality and membership tests add string literals. Defaults include booleans, empty, whitespace and Unicode strings, signed numeric examples and integer boundaries. Long integers stay in JSON's safe integer range. The first 64 guards can supply hints. Complex expressions and local aliases can be missed.
* **Collections.** Arrays and lists include empty, repeated and ordered examples. Sets contain structurally distinct JSON elements in one canonical order. `maxSize` applies to each collection and defaults to 2, up to 4. Set `includeNulls` to add null for JS values and Java references, including elements. Use null-tolerant collection constructors in those tests.
* **Hints.** `types` supplies or replaces a type. Use paths like `order.lines[].qty` for element fields. Untyped JS objects use fields visible in guards or hints. Unknown JS scalars fall back to mixed examples. Supply explicit types for ambiguous values, constructors, missing fields or erased Java generics. `values` replaces a scalar's entire domain. A misspelled or unused path fails the call.

For the [JavaScript scoring example](../demo/typed-inputs/score.js), supply the list element type. Joern guards provide the age threshold, boolean hints, region and tag literals.

```sh
node cli.js tool test_inputs '{"analysis":"ID","method":"score","types":{"credits":"List<int>"},"limit":512,"seed":42}' > cases.json
```

To test a property, convert the tag array to a set and check the result for every row. Save the tuple on failure. Try removing list elements or moving a number toward zero to simplify it.

```js
const assert = require('node:assert/strict');
const score = require('./demo/typed-inputs/score');
const result = require('./cases.json');
assert.ok(result.ready, result.hint);
for (const [order, credits, labels, member] of result.cases) {
  const tags = new Set(labels);
  const points = score(order, credits, tags, member);
  assert.ok(points >= -2 && points <= 15);
  if (order.buyer.age < 18) assert.equal(points, -1);
  else if (tags.has('blocked')) assert.equal(points, -2);
}
```

For [Java](../demo/typed-inputs/Score.java), use the same method name with the Java analysis ID. Bind objects to the listed field types and arrays to the declared lists, sets or arrays. The [executable test](../test/typed-inputs.test.js) constructs the Java objects, compiles a driver and checks every output against the JavaScript implementation.

## Sample or enumerate

`combinations` is the exact decimal count for the selected finite domains. `exhaustive` means this response contains every such tuple. Branches, unbounded collections and arbitrary strings require separate consideration.

* Small products are enumerated. Products above `limit` (default 128, maximum 1024) use seeded sampling with varied collection lengths. Keep the same seed, analysis and options to replay. Try another seed to explore different interactions.
* For exhaustive paging, start with `"offset":"0"`. Repeat with the returned `nextOffset` until it is null, keeping the same selection and domains. Offsets are decimal strings so large ranks retain precision. Each page is capped at 1 MiB of cases. A final page can have `exhaustive:false` when earlier pages hold the other tuples.
* Before enumerating a large product, narrow it with options such as `"values":{"order.buyer.age":[17,18,19],"credits[]":[-1,0,1]},"maxSize":1`. The reader bounds expansion to six nesting levels, 128 schema nodes and 1024 expanded nodes.

## Reproduce the coverage check

Run from the repository root with Node 22+ and JDK 17+. To measure Java branches too, set `DT_INPUTS_JACOCO_AGENT` to the absolute path of the JaCoCo runtime agent JAR and `DT_INPUTS_JACOCO_CLI` to the standalone CLI JAR.

```sh
node --experimental-test-coverage --test-coverage-include='**/demo/typed-inputs/score.js' --test test/typed-inputs.test.js
```

With seed 42 and 512 cases per language, Node 24 reported 100% line and branch coverage for `score.js`. JaCoCo 0.8.16 measured 22 of 22 branches in `Score.score`. The functions reject underage and blocked buyers, combine membership and region discounts, loop over credits and cap the result. The test uses synthetic retained projection records and runs the actual functions. These numbers characterize these fixtures only. The optional [live integration suite](../test/semantic.live.test.js) checks method selection against fresh Joern Java and JS/TS analyses.
