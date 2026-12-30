# Remote workspaces in dev-tool

[Run the live code-server extension](code-server.md) to switch checkouts, edit task files and run saved playbooks from the Command Palette or sidebar.

Design proposal for `codex/single-user-runtime` at `fa91751`. [Open the interactive prototype](workspace-prototype.html) in a browser. Admin uses simulated data. The IDE screens are captures of a running code-server instance with the preview extension and an isolated fixture. It works offline and resets on reload.

**Start with a task.** Pick the machine once when creating its workspace. From then on, open the task and go straight to the last file. The human and the agent see the same saved files. Changing the network leaves those files where they are. Every retained run names the exact input it tested.

![A task goes from three editing surfaces to one checkout, one snapshot, parallel analysis and tests, then back to the task](workspace-flow.svg)

## Walk through a refund bug

A customer paid $42 after a discount on a $50 order. The service refunded $50. Which amount reached the gateway, and what did the database actually record?

1. In **Tasks**, resume **PAY-184** on `build-02`. The second task uses the same repository and a separate checkout. The failed run and selected Java expression put you at the investigation immediately.
2. **Open IDE** to see the native Command Palette, then choose **Flow Map**. This capture uses the payment example shipped with the renderer. Choose **Back to Admin** to continue the refund scenario. Select the path nodes on the right. Follow the payment from the request through the amount calculation and positive-value guard to a possible gateway dispatch. A static path tells you where to look. It cannot establish that the call ran.
3. Choose **Use paid amount**. Before **Save**, the agent still reads the old bytes. Save, then open a stale path node to inspect the historical file. Choose **Re-trace** to compare the new value with the base. The prototype uses a preset edit and a single tab for demonstration. The product uses Monaco or code-server and a dedicated IDE tab.
4. **Run tests**. Compare the returned amount with the separately observed row. **Attach to task** makes the run easy for Open WebUI to find. Save another change to see why the passing run can no longer verify the current files.
5. In **Terminal**, inspect the simulated Admin session. Open **Office · routed**, simulate DNS failure and inspect the blocked request. Restore DNS or switch profiles. A switch creates a fresh session. The files and prior runs survive. The routed example illustrates the target capability.

The walkthrough strip belongs only to the prototype. The product adds one destination to Admin and one extension to the IDE.

## What should be on screen

![Admin with a task header, file tree, selected refund expression and static path](screenshots/workspace-concept-admin.png)

**Admin owns navigation.** Put Workspaces beside Workbench and add a resume link in task history and agent results. The list shows task, repo, owner machine, effective network and last run. Create asks for task and repo, with worker and profile prefilled from config. Resolve the saved assignment before showing defaults on resume. The header keeps the task, branch, base, saved digest, worker, network, jobs and IDE readiness visible. Give **Open IDE** the strongest emphasis.

| Surface | Normal use | When something goes wrong |
| --- | --- | --- |
| Files | Lightweight tree and Monaco editor. Reveal evidence beside the selected line on demand. | Keep the local draft. Compare with the new disk version and reconcile before saving. |
| Terminal | Attach to a named shell. Show the machine, profile and session together. | Reconnect to the same live session or explain why a new one is needed. |
| Changes | Git diff by default. Compare base and saved semantic paths for selected changes. | Missing base or analysis gets a specific recovery action. |
| Runs & Evidence | Inspect logs, JUnit, coverage, artifacts, observations and provenance. Attach a result by ID. | Distinguish cancellation, failed assertion, unavailable runner, incomplete artifacts and stale source. |
| Open IDE | Open a waiting tab synchronously, start or reuse one instance, navigate when ready. | Show starting, stopped or error with retry in the tab. Offer a regular link if popups are blocked. |

## Inside code-server

**Use stock code-server.** The extension adds task commands, a native sidebar view and result tabs. The offline walkthrough switches between screenshots of the [real code-server distribution](https://coder.com/docs/code-server/install). The [smoke test](../extensions/vscode/smoke.cjs) exercises the actual workbench, extension host and webview.

![Native code-server Command Palette filtered by Dev-tool](screenshots/workspace-concept-palette.png)

Press **F1** and type **Dev-tool**. Use **Dev-tool: Flow Map**, **Dev-tool: Path Trace**, **Dev-tool: Change Impact**, **Dev-tool: Semantic Comparison** or **Dev-tool: Workspace Coverage**. The [build script](../extensions/vscode/build.cjs) generates `contributes.commands` from the [view registry](../lib/views.js). The [extension](../extensions/vscode/extension.ts) binds those same IDs using `registerCommand`. They appear in the [native Command Palette](https://code.visualstudio.com/api/get-started/extension-anatomy) without opening a sidebar or selecting source first.

![Native Java editor and Explorer beside the existing semantic flow map in code-server](screenshots/workspace-concept-ide.png)

| Owned by | Responsibility |
| --- | --- |
| code-server and upstream extensions | Explorer, file search, editors, terminal, Git changes, diff, Java language features, Gradle, debugger, tests, editor groups, palette and keyboard shortcuts |
| Existing dev-tool backend | Task bindings, saved inputs, analysis, jobs, retained evidence, renderer registry and the HTML for each visualization |
| Dev-tool extension | Contribute task and visualization commands, list related context in a native Tree View and open existing renderers beside the source |
| Admin | Workspace lifecycle, network selection, agent handoff, evidence attachment and direct links to the managed IDE |

### Switch workspaces without leaving the IDE

Press **F1 → Dev-tool: Switch Workspace…** or click the current task in the sidebar. The Quick Pick marks the active workspace. The preview uses [VS Code’s open-folder command](https://code.visualstudio.com/api/references/commands) to change the actual source root between two isolated checkouts of the same sample project. It blocks switching with unsaved edits.

![Native workspace picker showing the current task and another checkout](screenshots/workspace-concept-switch.png)

For a managed remote workspace, a different owner or execution profile means a different IDE instance. Ask the coordinator to resume the target by workspace ID, wait for readiness, then open its private URL. Keep the original session available until the target is ready. Never switch by changing a label over the same files or by forwarding an arbitrary folder path. Jobs finish against their original workspace and profile.

### A task sidebar alongside Explorer

Use the Dev-tool icon to open **Task Context**. Explorer continues to show repository files. A separate [native Tree View](https://code.visualstudio.com/api/extension-guides/tree-view) shows information linked to this specific task.

![Context files and a saved playbook opened in the native editor](screenshots/workspace-concept-context.png)

| Section | Interaction | Backing operations |
| --- | --- | --- |
| Context files | Open notes and data in native tabs. Save with the last read revision. | Resolve the explicit task binding, then `context_list`, `context_read`, `context_write`. |
| Playbooks | Edit a saved script as JSON. Use its inline play icon or **F1 → Dev-tool: Run Playbook…**. | `script_list`, `script_get`, `script_save` and the existing [script runner](../lib/scripts.js). |
| Run results | Click a previous run to inspect its captured inputs and results without executing it again. | Retain a record in task context and use the [notebook renderer](../web/notebook-snapshot.js). Reopening a run after an edit marks its older revision. |

The extension uses virtual documents to keep notes and scripts out of the source checkout. A stale save fails. Running requires the saved revision. Keep a draft open on conflict and reconcile before retrying. Opening a file or a result has no execution side effects.

### Follow one refund across systems

![The playbook editor beside its combined run report](screenshots/workspace-concept-playbook.png)

The [example playbook](../extensions/vscode/refund-check.json) is a normal script. Its first step captures the paid amount from the API. Postgres uses a bound order ID. Kafka checks both the order and amount. The last step reads a retained baseline through `result_read`. One table shows which source disagreed. Expand individual cells to inspect the response, database row, event offset or earlier result. No second scripting language, graph engine or report editor is necessary.

For PAY-184 the API, event and prior run show 4200 cents. The ledger contains 5000. For PAY-191 every source shows 3600. The sample adapter uses fixed service responses, a real retained fixture result and real script assertions. It exercises no live endpoints. A latest-message lookup is sufficient only in this isolated example. For a live run use explicit correlation keys, partition checkpoints, bounded waits and a clear inconclusive state for missing evidence.

**Production boundary.** Replace the disposable [fixture adapter](../extensions/vscode/fixture-host.cjs) with the existing task-scoped tool client. Resolve the saved playbook ID and revision on the owner in one operation. Keep environment and credentials outside the file. Before dispatch show the target and effects, including HTTP writes. Bind run records to the task, playbook revision, effective profile, parameters after redaction and result IDs. Preserve errors and partial evidence. Add cancellation and per-step progress through the existing job controls.

### From the tested preview to the live product

1. **Tested now.** Build a sample for every built-in visualization using the same `views.render` as the product. The capabilities view uses the registry graph from an empty config. Each command opens its packaged sample in an isolated webview beside the active editor. Static visualization tabs say *Sample*. The disposable workspace preview additionally reads and edits fixture context, runs scripts against fixture adapters and renders the resulting evidence.
2. **Live result selection.** Keep the command IDs. Resolve the current task from a worker-provided manifest and match retained results by view, workspace and digest. Use native Quick Pick when there are several matches. If none exist, offer a compatible existing analysis after validating the selection, or explain what input is missing. Never silently substitute sample data.
3. **Dynamic views.** Generate a direct palette entry for each built-in at packaging time. Add a single *Dev-tool: Open Visualization…* command for runtime-only views using `view_list` and native Quick Pick. New custom views remain discoverable between releases. List unsupported renderers with reasons.
4. **Rendering and navigation.** Retrieve data through `result_read` and request the existing sandboxed renderer from the trusted host. Keep credentials outside webviews. Bind only validated result and source references to native navigation. Never pass arbitrary commands or paths from rendered HTML. Use native Git diff for file comparisons. Reserve tool visualizations for additional information such as semantic changes.
5. **Acceptance.** In a clean worker image, assert palette entries against the shipped registry, invoke every supported command with a matching fixture, test a missing result and stale revision, then verify one real Joern trace and an exact source jump. Separate sample rendering from real analysis in the test report.

To reproduce the local smoke test with project dependencies, Playwright Chromium and a [standalone release](https://github.com/coder/code-server/releases/tag/v4.151.0) available, run the following from the repo root.

```sh
node --test extensions/vscode/preview.test.cjs
node extensions/vscode/smoke.cjs /path/to/bin/code-server
```

The test launches a password-protected loopback listener with a temporary profile, exercises the native palette and Flow Map inspector, then stops the server. Use `--preview` as the final argument to explore the disposable fixture in a visible browser, or pass a screenshot output directory instead. Closing the preview deletes its temporary edits and run history. Verified locally with code-server 4.151.0 and Code 1.151.0. The test checks manifest parity for every built-in and exercises Flow Map, native note and playbook saves, execution and workspace switching.

On small screens, use one pane at a time with a return-to-source action. Preserve drafts, selected file and scroll position across navigation. Keep keyboard focus on the initiating control or new content, announce errors and job completion, and support both themes.

![Review with a passing run, stale earlier failure, JUnit output and a separate database observation](screenshots/workspace-concept-results.png)

## Keep the architecture small

Keep the [single-user runtime](single-user-runtime.md) and its one `dt --config …` launch. One laptop application starts MCP and the private Admin entry point. The optional worker installer and Open WebUI remain the deployment path. Managed IDE support should be an advertised worker capability. A laptop-only installation must still start without the IDE image.

| Boundary | Responsibility | Design rule |
| --- | --- | --- |
| Config | Repository settings, worker names, default execution location and network profiles. | Read one config revision. A profile identifies routes, DNS, policy and the peer. Keep VPN credentials on that peer. |
| Storage | Laptop holds task bindings, catalogs, result references and collected evidence. The assigned machine holds the writable checkout, settings and caches. | Persist one binding per task and canonical repo. Only its owner resolves filesystem paths. |
| Execution | Local or SSH provider handles files, snapshots, IDE, shells, jobs, network and cleanup. | Bind each operation to the saved workspace. Unsupported capabilities return a reason. |

```mermaid
flowchart TB
  Admin["Admin · Files, Terminal, Changes, Runs"] --> Browser["Private browser ingress"]
  Agent["Open WebUI or MCP client"] --> MCP["One dt tool"]
  Browser --> Registry["Laptop · existing task and tool registry"]
  MCP --> Registry
  Registry <--> Store["Task bindings and retained evidence"]
  Registry --> Provider["Resolve workspace ID to assigned machine"]
  Provider --> Local["Embedded provider"]
  Provider -->|SSH| Remote["Worker provider"]
  Local --> Operations["Same operations on the selected owner"]
  Remote --> Operations
  Operations --> Tree["Persistent source and private IDE state"]
  Tree --> Capture["Freeze saved files by digest"]
  Capture --> Analysis["Joern"]
  Capture --> Tests["Gradle and isolated test services"]
  Analysis --> Store
  Tests --> Store
```

**The important change is storage ownership.** Today [workspace open and reuse](../lib/workspace.js) assumes local paths and matches repo, ref and URL inside a scope. The [native coordinator](../native/src/coordinator.rs) canonicalizes a laptop root and builds the snapshot there. Those assumptions work for shipping builds to a PC. A persistent remote IDE would otherwise create a second independently edited copy.

Introduce a narrow provider behind existing operations. Bind a task to its checkout atomically, reuse it across reconnects, and keep branch changes inside it. Resolve aliases before creating the binding. Existing local IDs stay local. Keep legacy non-task behavior compatible. If the owner is offline, show last collected results and offer reconnect. Never create a replacement checkout automatically. Keep the existing per-call placement path for unrelated operations. For managed workspaces, reject overrides that conflict with the binding or active profile.

### What changes in this branch

| Starting point | First change |
| --- | --- |
| [Personal listener](../server.js), [MCP adapter](../lib/personal.js) | Personal mode serves only MCP and rejects browser origins. Preserve that boundary. Start a separate private browser listener, reuse existing Admin session and route checks where applicable, and keep the Open WebUI reverse forward MCP-only. Verify the bundled binary includes the required web assets. |
| [Task runs](../lib/task-harness.js), [workspace tools](../lib/tools-code.js), [editor operations](../lib/tools-workspace-editor.js) | Resolve one task and workspace ID for Admin, extension and agent. Move filesystem calls behind the owner. Audit callers of local paths, including search, patch, Git, semantic indexing and tests. Disable unsupported remote operations explicitly until converted. |
| [Admin](../web/admin.html), [Workbench](../web/workbench-entry.js), [editor](../web/editor.js) | Reuse the Monaco setup, file actions and existing result navigation. Keep page state in the task URL and draft state local to the editor. |
| [Artifacts](../native/src/artifacts.rs), [journal](../native/src/journal.rs), [dispatch](../native/src/dispatch.rs) | Reuse file rules, hashing, admission, cancellation and recovery. Let the owner produce a snapshot receipt and resolve it for jobs. Keep the laptop-root path for legacy dispatch. |
| [Placement](../lib/placement.js), [peer connections](../native/src/coordinator/peers.rs), [gateway](../native/src/gateway.rs) | Extend capability negotiation and profile lifecycle. The existing DNS and IPv4 TCP path is limited. Advertise full routing only after process and container checks pass. |
| [Discovery](../lib/tools-discovery.js), [semantic tools](../lib/tools-semantic.js), [views](../lib/views.js), [retained results](../lib/tools-context.js) | Share tool discovery, execution and result retrieval. Add typed lifecycle and streaming operations only where the registry cannot express them. |

### Contracts to settle before UI integration

These are shared records carried by existing interfaces. Keep absolute paths and credentials private to the owner.

| Record | Minimum information |
| --- | --- |
| WorkspaceDescriptor | Workspace ID, task, canonical repo, base, branch, saved revision, owner, capabilities, effective profile, IDE state and active jobs |
| NetworkProfile / TerminalSession | Requested profile, effective revision, peer, route and DNS health, last error, workspace, session name and generation |
| SnapshotReceipt | Workspace, base, immutable tree digest, manifest version, capture time and retention reference |
| SourceLocator | Task, workspace, repo, base, snapshot, file digest, relative path, range with declared coordinate convention and analysis ID when available |
| Job / ResultRef | Job, snapshot, effective network revision, worker, toolchain, outcome, artifact references, completeness and task attachment |
| RendererHost | Validated messages for opening source, inspecting a result, comparing and attaching. The extension host handles credentials. |

### Saving, running and returning to evidence

```mermaid
sequenceDiagram
  participant U as Editor or agent
  participant W as Workspace owner
  participant J as Runner or Joern
  participant T as Task history
  U->>W: Save file with expected revision
  alt Another editor changed the file
    W-->>U: Conflict and latest revision, keep draft
  else Save accepted
    W-->>U: New revision, notify other readers
    W->>T: Invalidate current evidence until digest checked
    U->>W: Run against saved source
    W->>W: Capture stable manifest and pin its bytes
    W->>J: Snapshot plus effective network revision
    opt More edits while running
      U->>W: Save a newer version
    end
    J->>T: Result plus original snapshot and network
    T-->>U: Current, historical or unknown source
  end
```

- Use revision checks on managed writes. Observe IDE and shell changes on the owner, rescan after missed events and recheck before saving. Pause agent writes through existing task controls and acknowledge after pending writes settle. Native filesystem writers can bypass an application lock. Preserve recovery copies and test simultaneous writes before claiming conflict safety.
- Reuse tracked changes, deletions and eligible untracked files from the native manifest. Keep Git metadata, secrets, generated output and caches outside inputs. Prefer an atomic filesystem snapshot. Otherwise copy into a new immutable store, check file hashes and revalidate the manifest, retry on movement and reject unstable capture. A watcher counter alone cannot prove consistency.
- Build in private scratch space from the receipt. Keep writable Gradle homes separate from IDE state and concurrent builds. Pin inputs through the run and retain historical sources while referenced. A different profile gets its own warning even if the source matches. Resolve exact file bytes for every jump. If history has expired, show missing provenance and offer re-analysis.
- Idle stop frees compute. Preserve `source/`, `ide-state/`, `gradle-home/` and terminal metadata under the workspace ID. Reconcile journals after restart, expire abandoned leases and require explicit cleanup of persistent workspaces. A reboot can end live shell processes.

## Two paths through the network

```mermaid
flowchart LR
  Browser["Laptop or worker browser"] -->|HTTP and WebSocket| Admin["Private Admin ingress"]
  Admin -->|Local transport or SSH| Endpoint["Workspace IDE and PTY endpoint"]
  subgraph Owner["Execution on the selected machine"]
    Endpoint --> Live["IDE, tmux, Java and extension host"]
    Jobs["Snapshot jobs and test containers"] --> Profile["Effective execution profile"]
    Live --> Profile
  end
  Profile -->|Configured prefixes and DNS zones| Peer["Named VPN peer"]
  Peer --> Private["Private dependencies"]
  Profile -->|Other destinations| Policy["Direct or blocked as configured"]
```

**Browser path.** Resolve a stable workspace URL to a registered private instance. Validate the session, origin and permitted preview mapping, including WebSocket upgrades. Keep code-server authentication unless isolation behind authenticated ingress is proven. Separate preview content from privileged Admin state. Test redirects, assets, extension webviews, reconnect and previews from both machines. Avoid exposing arbitrary host and port forwarding.

**Process path.** Default to the configured local profile. Label direct, enforced offline, limited TCP and routed distinctly. Prove a Linux namespace and routed link to the configured peer early, including return routes, split DNS, IPv6 policy, UDP and Docker subnet overlap. Keep control traffic independent. When the peer or resolver fails, block protected traffic and show the failure. Preserve Admin access. Disable unsupported combinations on native hosts.

**Switching.** Preflight the new profile, show affected jobs and shells, save drafts, drain or explicitly cancel jobs, then stop IDE and tmux. Tear down the old routes, verify the new ones, advance the profile generation and restart the IDE. If activation fails, show stopped and offer explicit retry or restoration. Reject late messages from old sessions. Admin uses xterm.js with a worker PTY and named tmux session. Keep the agent’s bounded `workspace_terminal` contract.

## Implementation order and exit tests

Start the network and image feasibility checks during stage 0. They can change the deployment design. Build the first working vertical slice before investing in IDE polish.

| Stage | Deliverable | Test before moving on |
| --- | --- | --- |
| 0 · Contracts and feasibility | Shared fixtures and capability matrix. Probe private Admin launch, code-server webviews, Java activation, routed networking and isolated Docker on the actual worker. | Validate old and new messages, missing capabilities and readiness errors. Record real host blockers separately from fixture results. |
| 1 · Shared checkout | Provider binding, local compatibility, remote create/resume/read/save, minimal Admin list and Files. Resolve the same ID through MCP and the IDE workspace picker. | Open two tasks on one repo concurrently. Edit from each client, reject stale writes, restart both machines, disconnect the owner and verify isolation and recovery. |
| 2 · Immutable jobs | Owner-side snapshots, receipts, result retention and basic Runs tab. | Edit, add and delete files during capture and execution. Reject unstable inputs, reopen historical source, cancel and reconnect without duplicate dispatch. |
| 3 · Network and terminal | Effective profile, real routing, PTY, tmux, resource limits and session lifecycle. | Check DNS, HTTP, ordinary TCP, UDP and JVM probes, direct and blocked destinations, loss and restoration, profile switches, resize, backpressure and two simultaneous workspaces. |
| 4 · Managed IDE | Pin code-server, JDKs and VSIX dependencies. Start, stop and reconnect through private ingress. Share the workspace and terminal. | Launch in one click on a clean worker. Verify Java navigation, browser previews, same shell, external edits, dirty buffers, idle stop and persistent settings after restart. |
| 5 · Semantic review | Bind the task sidebar, playbook actions and visualization commands to real saved records. Validate exact historical navigation. | Trace a real Java expression through Joern, inspect guards, change the input, re-index and compare. Test unknown provenance, Unicode ranges and registry coverage. |
| 6 · Verified runs | Focused, normal and integration Gradle jobs, isolated Testcontainers, independent observations and task attachments. | Run a real failing then passing PostgreSQL regression. Verify mapped ports, mounts, DNS, cleanup, JUnit, logs, coverage when produced and Open WebUI retrieval. Add Kafka where supported. |
| 7 · Release | Bundle laptop assets, worker images and lockfiles. Exercise fresh install, upgrade, rollback and offline recovery. | Run existing Node and Rust suites, extension tests and real Playwright journeys. Capture home, files, IDE flow, network, tests and review. Repeat with two tasks and verify no mixed results or routes. |

After the contracts settle, **A** owns the provider, **E** routing and PTY, and **B** packaging and ingress. **D** can build Admin and **C** the extension against those fixtures while **F** handles snapshots and evidence. **G** maintains the real journey from day one. The stages specify integration order. Each merge should leave local execution usable.

### Release decisions to verify on real machines

- Lock the image, runtime JDK, project JDK and Java, Debugger, Test Runner, Java Project Manager, Gradle, Spring Boot and YAML extensions. Check transitive manifests, licenses, checksums and API compatibility. Build the first-party TypeScript VSIX with esbuild and vsce. Supply its workspace manifest outside the repo.
- Use the existing tool registry to discover and resolve visualization inputs. Keep generic tool execution in Admin and MCP. Generate an inventory comparing live tools and views with native, embedded, fallback or unsupported handling and a reason. Fail tests for unexplained omissions. Keep the tool client in the extension host.
- Validate a worker-managed isolated Docker API for Testcontainers. Prefer rootless when the fixture passes, otherwise use a dedicated VM. Never mount the host daemon into the IDE or project. Test the dependency containers’ actual routes. Terminal logs, static analysis, runner results and independently observed effects are separate claims.
- For each implementation stage, rebuild changed sources with `npm run build`, run the affected tests and retain the output. Include `npm test` and `cargo test --locked --manifest-path native/Cargo.toml` in the release check. Report missing live dependencies as unverified. Screenshots from this proposal are design examples only.

**First merge target** — From Admin and the one MCP tool, open the same remote task, save a change from either side, recover after restart and prove a different task on the same repo stays untouched. This establishes the ownership rule that every later feature depends on.
