# Independent dev-tool comparison

The [review](../../docs/executor-comparison.md) interprets the [recorded run](results.json).
This is an opt-in comparison of two Git revisions. Neither implementation supplies expected values.
No application module, oracle, test helper, live home or service data is imported.

## Run

From the repository root on macOS with Git, Node 24, Cargo and Rust stable installed, use the following commands.

```sh
rustup component add llvm-tools-preview
test/independent/compare.sh > /tmp/dt-results.json
```

By default Git must contain both commits, `525b331` and `4a5ab33`. The latter is on
`codex/rust-executor`. To compare new revisions, set `BASE_REF` and `NATIVE_REF` to commits or refs.
Build and commit up-to-date bundles first if comparing changed product source.
The launcher extracts tracked files, builds the candidate's locked Rust binaries
in temporary storage and uses each revision's own packaged Node server.
Cargo needs cached crates or registry access. Set `CARGO_NET_OFFLINE=true` to require cached crates.
Set `MEASURE=0` for behavior and source metrics alone. The code targets Unix.
On Linux the script only requests coordinator coverage because the worker is killed on shutdown.
The recorded measurements are from Intel macOS with continuous profiles for both binaries.

The native worker reserves loopback ports 4001, 4101 and 4201. The runner checks them first.
Each profile uses a private temporary home, random synthetic credentials and a separate cache.
Only locally generated arithmetic tests run. The trusted-local worker has **no container sandbox**.
Use trusted Git revisions. No SSH, real credentials or external data systems are required.
The suite restarts each server once. It deletes the temporary homes and build after normal completion.

JSON goes to stdout. Failures and totals go to stderr. A completed run exits 1 if any checked
expectation failed and 0 if all passed. These revisions intentionally produce a nonzero result.
Do not treat a missing or incomplete JSON document as a completed comparison.
The harness reports setup failures separately through stderr. It is separate from `npm test`.

## How to read the data

- [fixtures.cjs](fixtures.cjs) writes a small, independent SQLite v1 example with FTS5, an older generation, a usage edge, text-only and index-only environments, scoped result JSON and team config. It does not exercise the application's publisher.
- [contracts.cjs](contracts.cjs) checks semantic projections of MCP responses against explicit values. It includes a known v1 cursor, UTF-8 byte boundaries, typed aggregates, rejected calls, build outcomes, job polling, restart and policy reload. A rejection must match its expected reason. A transport exception cannot satisfy a denial check.
- [run.cjs](run.cjs) compares the registered MCP names and serialized input schemas for the fixture user. Schema changes include descriptions and key order. The top-level `differences` array compares common assertion outcomes, including the actual values of failures. Equal passes mean agreement on the asserted fields only. Worker-only checks are under `worker.cases`.
- [structure.cjs](structure.cjs) counts JS under `lib/` plus CLI and server, and Rust under `native/src/`. Counts include comments and inline tests. Its graph follows literal relative CommonJS requires, including lazy ones. Dynamic paths and cross-process calls are outside the graph. The counterfactual removes one edge in memory.
- [coverage.cjs](coverage.cjs) merges function entries by source offset across V8 profiles of the packaged server and reader threads, including both launches. [flush.cjs](flush.cjs) requests a snapshot before shutdown. V8 reports functions that it recognizes, including module wrappers. Lazy compilation can change the denominator. The scope excludes dependencies, separate bundles and front-end assets. LLVM uses the Rust toolchain's own tools, only instrumented `native/src/` files and the binaries listed in each profile. The runner checks that native SQLite and result operations executed and, on macOS, that worker code ran. The percentages describe this suite alone.

## Single-user branch

The earlier comparison uses the protected `up` and worker modes. Test the separate one-tool listener with a built executable from this branch.

```sh
cargo build --locked --manifest-path native/Cargo.toml
node --test test/placement.test.js test/independent/personal.cjs native/personal-install.test.cjs
node native/embed.cjs
DT_BINARY=native/target/release/dt node --test test/independent/personal.cjs
```

[personal.cjs](personal.cjs) uses HTTP against the actual executable and a disposable config. It checks a local Node build, retained results, remote dispatch and recovery across a default change, network exit selection, query socket separation, missing workers and real OpenSSH forwards. [ssh-fixture.cjs](ssh-fixture.cjs) simulates remote Linux workers and reports. The OpenSSH check uses a local ssh2 server, generated keys and a synthetic probe. SSH cases run on Unix. The installer check mocks Docker, systemd and downloads. None of these tests require access to your infrastructure.
