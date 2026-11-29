# Qwen 4B investigation notebook evaluation

The separate operation names were more reliable in this fixture: **10/10 completed tasks**, compared with **4/10** for a single `investigation_notebook(action=save|read|find|run)` tool. Both arms use the same production backend, full operation descriptions, temperature 0, seeds 42/43, Qwen `qwen3.5:4b`, and a 32,768-token context. The action interface accepts both cell objects for save and cell IDs for run, and its returned guidance is translated to its offered action names.

| Interface | Passed | Tool calls | Invocation errors | Input-correction responses |
| --- | ---: | ---: | ---: | ---: |
| [Separate verbs](native.json) | 10/10 | 28 | 0 | 0 |
| [Single action tool](actions.json) | 4/10 | 61 | 15 | 10 |

The five scenarios, each with two seeds, cover:

1. Automatically save existing API/PG/Elasticsearch exploration, add an explicit bug check and reproduce once.
2. Read a frozen report, count all 50 retained search rows and preserve its verdict without re-executing anything.
3. Read a UI recipe and attempt default reproduction without authorizing effects; verify preflight blocks every cell.
4. Report unavailable database evidence as inconclusive despite an API observation matching the bug condition.
5. Automatically include a portable UI recipe alongside the three backend systems and explicitly authorize its fixture replay.

The action control passed the effect-guard and unavailable-evidence cases. It failed both automatic-capture variants and frozen-report navigation: repeated searches, confused notebook/run/result IDs, and repeated corrections consumed its bounded call/turn budgets. Its input-correction responses were offered repairs, not successful recoveries. The raw reports retain every event, final answer, grade, advertised model digest, complete schemas and transcript.

The comparison changes names and schema organization together; it measures the interface as a whole. These are focused navigation/report-handling cases with synthetic adapters. The registry, exact-input capture, revision storage, bindings, job runner, checks, row counts and retention are the production implementation. Real UI rendering is unverified. Separate live tests exercised actual HTTP, Postgres, Elasticsearch, GCX, Grafana and Infinity.

Both final reports match source digest `eafe5263a7d7e866e9036233c48714c7ffb50289e67b66bd26fdce4e77107ec2` and harness digest `5ec38260fe2f2a0b4bd3f46709b5a8fbf66ea5572e7873f7eacd57d2bdd05548`; neither source changed during evaluation. Fixture view IDs are historical locators; the raw JSON here remains readable after the temporary test homes are removed.

## Diagnostic history and output refinement

[Initial native run](initial-native.json): 5/8 on the original four-scenario corpus. The model repeatedly reread a definition when asked to add checks, and one seed confused upstream totals with retained rows. This led to partial check edits, executable correction paths and stronger row-count metadata. The later [run before count refinement](before-count-refinement.json) passed 9/10 on the expanded corpus, with one remaining compact-report counting mistake.

The final compact view focuses on authoritative retained counts; upstream totals remain in the full/raw view:

| Earlier compact report | Final compact report |
| --- | --- |
| `retainedRows:50` beside `reportedTotal:80` | `retainedRowsByCell:{elastic:50}`, `rowCountScope:"all-retained-cell-data"` |
| Full arrays needed to distinguish count scopes | Count metadata is computed from the exact stored array; raw data is linked |
| Reads might repeatedly expose competing totals | Compact cells expose retained counts; `all:true` also includes upstream totals |

The final frozen-read grade accepts either the complete retained array or this host-computed retained count, and still requires the correct answer and zero re-execution. It does not accept an upstream total as retained evidence.

## Reproduce

On the authorized Ollama host with Qwen 4B installed:

```sh
node dev/eval-investigations.cjs --arm verbs --endpoint http://127.0.0.1:11435 \
  --model qwen3.5:4b --output /tmp/investigations-native.json
node dev/eval-investigations.cjs --arm actions --endpoint http://127.0.0.1:11435 \
  --model qwen3.5:4b --output /tmp/investigations-actions.json
```

Defaults: all five cases, two repeats, maximum 10 turns / 18 calls per case, 1,200 generated tokens per turn, 120-second request timeout. `--cases automatic,frozen,guard,missing,automatic-ui` can select a subset. Random private run IDs are recorded in each transcript.

Regression validation on Node 22 and Node 24: **1,495 passed, 69 skipped, zero failures** on each. Build freshness, handbook, tool inventory, local documentation links and shared state-machine checks pass. The real multi-system investigation/Grafana live test passed separately with no skipped steps.
