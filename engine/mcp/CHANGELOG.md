# @trailstep/mcp

## 0.6.0

### Minor Changes

- 6936e51: ### Shared CLI machine contract, workflow discovery/tags, static MCP tools, and watch redesign
  
  **Breaking (pre-1.0) public surface removals.**
  
  - `@trailstep/cli` no longer exports `generateMcpToolJson`, `McpToolGenerationError`, `McpToolWorkflowInput`, `mcpToolInputFromWorkflow`, or `workflowSourceSnapshot`; per-workflow `.trailstep/mcp/trst_<id>.json` generation, refresh-on-add/update/mcp-startup hooks, and removal cleanup are retired. `trailstep update --workflows --check` is rejected as an unknown option; `trailstep mcp` startup prunes only legacy TrailStep-owned (`generatedBy: "trailstep"`) `trst_*.json` files and leaves foreign files untouched.
  - `@trailstep/mcp` no longer exports `loadPerWorkflowTools`, `PerWorkflowToolDefinition`, `resolvePerWorkflowToolsEnabled`, `TrstAnswerOptions`, `TrstAnswerResult`, `TrstListOptions`, `TrstListResult`, `TrstListWorkflowEntry`, `TrstResumeOptions`, `TrstResumeResult`, `trst_list`, or `trstList`. It exposes exactly six static tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_watch`, `trst_answer`, `trst_resume`), each a thin spawn-and-forward wrapper over the CLI machine contract: exit `0` (plus `trst_watch`'s normal crash/unknown exits `2`/`3`) maps the bare CLI JSON payload to `structuredContent` plus serialized JSON text and `outputSchema`; other non-zero exits map to `isError: true` with the `{error:{code,message,details}}` envelope. The retired `mcp.perWorkflowTools` config key is tolerated and ignored (no hard failure).
  
  **CLI machine JSON and discovery contracts (`@trailstep/cli`).**
  
  - One shared `--json` contract (and `--machine-json` for `answer`/`continue`): one bare success payload on stdout with exit `0`; on failure stdout is empty and stderr carries exactly one `{error:{code,message,details}}` object; `--jsonl` remains raw NDJSON; exit codes stay `0`/`1` with watch's `2`/`3`.
  - `trailstep <workflow-ref> --json` validates workflow input against the declared schema before creating a run, returns `{runId,runDir,status:"started",workflow}`, and reports `validation_failed` with `details.diagnostics`, `details.inputSchema`, and `details.exampleInput`; unknown refs report `workflow_not_found` with `details.suggestions`. `answer`, `continue`, `output`, `runs`, and `watch` machine outputs align with the shared contract.
  - Workflow definitions gain optional normalized `tags`; `trailstep workflows list` (query/tag/limit/cursor/detail brief|full, deterministic ordering, catalog-only) and `trailstep workflows describe <ref>` (any CLI-resolvable ref, full entry with `hasInputs`/`requiredInputs`/`inputSchema`/`exampleInput` rules) implement progressive discovery, reusing the shared `workflowInputSchema` and `inputTemplateForWorkflow` helpers. The interactive `trailstep workflows` editor is unchanged.
  - `trailstep watch` is a blocking wait-for-attention call returning only for waiting (attention default), terminal, crashed, timeout budget expiry, or abort; `--wait-for terminal`, default 240-minute budget with no hidden ceiling, `--max-wait-ms 0`/`--no-follow` single-shot snapshots, `--verbosity brief|normal|full`, cursor persistence/override/`--since beginning`, bounded digest/raw lines, compact human transition logging, `--json` snapshot vs raw `--jsonl`, `--progress-jsonl` advisory stderr progress, exit codes `0`/`2`/`3`/`1`, and honest no-live-owner crash classification (including empty trails).
  
  **Core and authoring (`@trailstep/core`, `@trailstep/authoring`).**
  
  - `@trailstep/core` adds the optional `Workflow.tags` metadata and exports `normalizeWorkflowTags` (trim, lowercase, drop empties, dedupe, stable first-seen order) through both the authoring namespace and package surface; `defineWorkflow` returns normalized tags. It also exports `coerceScalarStrings` for the shared pre-run scalar-coercion validation path.
  - The shared run-state classifier now classifies an ownerless trail (including an empty trail with no live owner) as `stale`/crashed (`no-live-process`) instead of `unknown`/`started`, while a live `run.lock` stays active/started; run summaries and the watch projection follow the same classifier and helpers consumed by CLI watch and MCP watch.
  - `@trailstep/authoring` receives the `tags` typing through its re-exported `Workflow`/`WorkflowBuilderOptions` and `defineWorkflow` facade and documents tag-based discovery.
- adaa8e2: Residual cleanup for the CLI/MCP contract and workflow discovery:
  
  - Runtime `Schema` values must carry a plain-object `jsonSchema`: `defineWorkflow` rejects malformed input/inputShape schemas, and CLI/MCP machine consumption (`run`, `workflows list`, `workflows describe`) fails closed with stable `invalid_workflow_schema` instead of emitting `inputSchema: null`; CLI `input-template` fails closed with the same clear invalid-input-schema message (no machine JSON mode). Valid custom schemas that include `jsonSchema` keep working and `inputSchema` is always an object when `hasInputs: true`.
  - Catalog discovery tests cover local > project precedence, project namespace shadowing of global namespaces, reserved `project`/`global` layers, and skipping unresolved registered entries; unknown-ref suggestions now exclude entries whose targets fail resolution.
  - `@trailstep/mcp` exports its shared CLI-entry resolver (`resolveCliEntry`, `TRAILSTEP_CLI_ENTRY_ENV`), and `@trailstep/cli` uses it for background continue, removing the duplicate detector and the explicit-path normalization divergence; legacy `--resume` (including `--resume=value`) is rejected with no value and selects machine JSON mode regardless of `--json` order.
  - Documentation and pending release notes reflect the retired per-workflow MCP tool JSON generation, the watch normal `2`/`3` exit mapping to `structuredContent`, and the sandbox fixture uses the current authoring API.

### Patch Changes

- 6ffb5ce: A `step.cancelled` now terminates the matching pending wait for answerability and continuation. `listPendingWaits` resolves a wait only when a later `step.cancelled` has the same `stepId` and branch identity, where an absent branch is the implicit root branch. Cancelling one parallel branch no longer resolves a same-id wait on another branch, and a cancellation never erases a wait that started after it. The scheduler now decorates `step.cancelled` with real branch provenance, and `trailstep cancel` emits one branch-attributed cancellation per pending wait instead of an unscoped cancellation for only the latest wait.
  
  A legacy `step.cancelled` without branch identity cannot be attributed to a parallel branch. `listPendingWaits` withholds that branch wait instead of resolving an arbitrary branch, and the new `listWaitCancellationAmbiguities` projection lets CLI and MCP answer report the ambiguity and refuse to write an answer. `trailstep answer` and `trst_answer` now evaluate waits in the current lifecycle cycle and report the legacy ambiguity instead of guessing.
  
  Behaviour change: a cancelled wait is no longer answerable or continuable. `trailstep cancel` followed by `trailstep continue` now clears the pending cancellation marker, then fails closed with `Run is not waiting`; recovery is through `trailstep retry`, which re-enters the cancelled step and parks on a fresh wait. The core cancellation integration test now proves this retry recovery path. Watch/classifier projections no longer present a cancelled or legacy-ambiguous wait as pending.
- 1d83795: Dashboard, MCP, and Pi-provider sweep hardening:
  
  - Dashboard event reducer preserves the durable trail append order instead of re-sorting same-millisecond events by timestamp and random UUID, and the SSE stream route confines run directories through core's realpath run-identifier validation so a symlink inside the runs root cannot escape it. Core's new `resolveContainedRunArtifactPath` also confines realpaths of run artifacts (`events.jsonl`) to the canonical run directory, shared by core's event-log reads/writes, the dashboard SSE route, and MCP watch, so a symlinked `events.jsonl` inside a legitimate run directory is rejected.
  - Provider-pi's session reader no longer treats a header-only session as budget-exceeded when `maxEntries` is 1; a file with a following record still stops at the entry limit.
- b68593f: DRAIN3 D3 sweep defaults:
  
  - `trst_resume` now checks the durable run lock and takes a short-lived per-run resume claim before spawning, so a second concurrent or retrying call attaches with `status: "already-running"`, `alreadyRunning: true`, and never launches a duplicate `trailstep continue` child.
  - `trst_resume` attributes detached-continue progress to the spawned child's pid (new lock nonce or trail growth while it owns the lock) instead of treating any run-global trail growth or lock change as evidence this resume started; the returned status remains the run's whole-trail state.
  - The strict dead-code gate now fails on unallowlisted non-symbol findings (unused files, dependencies, duplicates, and future knip `other` classes), joined by a new `other` allowlist surface with `kind` + expiry discipline. The unused root `@trailstep/provider-pi` dependency is removed, the duplicate `@trailstep/trailtest` `testkitPackageMarker` alias is deleted, and the accepted-but-unwired provider evidence loader is allowlisted with finding `AS13-5` and an expiry as a product decision while its test-support fixtures are permanent test-only file entries.
  - The dead production file `ProviderEvidenceLoader` remains as the accepted ARCH-003 extension point (allowlisted, not deleted); test-support fixture files are allowlisted as permanent test-only fixtures.
  - `scripts/check-lockfile-sync.ts` now also compares the lockfile `settings` block against declared `pnpm-workspace.yaml`/legacy `.npmrc` settings and pnpm defaults; the inert `.npmrc` `auto-install-peers=false` line is removed so the lockfile's `autoInstallPeers: true` matches pnpm's default.
  - The create-flows inventory contract tests now assert the repo-local `scripts/arch-inventory.ts` exists instead of skipping when it is missing.
- 28e385b: Live-validation defect fixes across the run-state classifier, CLI/MCP surfaces and flows:
  
  - Blocked outcomes are now reported through summaries and the status contract row instead of being dropped.
  - Runs with large trails and a live lock are classified correctly, and root workflowId is recovered from the head of the trail.
  - Workflow input templates and `exampleInput` now emit required-only, schema-valid values.
  - Wait answer hints are schema-valid and shell-quoted safely.
  - Machine-mode provider runs capture stderr and mirror it to the human stream, while machine warnings stay quiet.
  - Unknown workflow refs matched by the hash grammar now return workflow suggestions and input-template recovery hints.
  - The orchestrator description ref now resolves against the published architecture set.
- 49fb146: Keep a detached `trst_run_workflow` CLI alive after the tool returns: the wrapper now redirects the child's stderr to a private temporary file instead of a pipe it closes on hand-off, so later provider stderr writes (for example warnings after `agent.promptSent`) cannot hit `EPIPE` and abort the background run. Early-exit stderr diagnostics are still read from that file (bounded to about 1 MiB), and the file is removed on a best-effort basis.
- 0add27f: `track.json` and `branches/<id>.json` are no longer written or read: the event trail is the single source of run state. `RunSummary.track` and `trackWarning` remain and are rebuilt from the fold; the public names `TrackSummary`, `BranchSummary`, `TrackStateSignal` and `readTrackStateSignal` are removed. `@trailstep/cli`'s cancel acquires the run write path under the lock, and `runs`/`watch` read the trail fold instead of a track snapshot. `@trailstep/mcp`'s `trst_watch` folds the trail and lock and no longer reads `track.json`. A run directory created before this release still classifies from its trail; its `track.json` is left untouched on disk.
  
  Classifier and contract re-baseline: non-empty lockless trails now classify `stale` (no-live-process) instead of `unknown`; a live track snapshot no longer implies an active owner. The 30-row contract matrix re-baselines 15 rows (`started-only-no-track`, `running-track-live`, `waiting-track`, `cancelled-resumed`, `failed-retried`, `wait-earlier-cycle-resumed`, `dangling-step-no-track`, `bare-cancel-no-track`, `bare-cancel-waiting-track`, `bare-cancel-superseded`, `cancel-after-resume`, `eventless-live-track`, `running-track-live-dead-lock`, `eventless-terminal-track`, `bare-cancel-malformed-track`), each carrying a reason note. The evidence query projector revision advances 4 -> 5 because `execution.coverage` now derives from the bounded event scan plus run-lock observation instead of a track read.
  
  Public surface and behavior details: `ClassifyRunStateOptions` drops `trackSignal`, `maxTrackBytes` and `signal`; `readRunEventsSince().text` is now delta-only (the text read since the cursor, not the whole file) and its doc comment says so; `StorageEligibilityCode` drops `eventless-terminal-track`, `track-missing` and `track-unreadable`, and `StorageTrackObservation` is always `missing`; `listRunSummaries` accepts `limits: { maxRuns, deadlineMs }` and surfaces `trackWarning` when its bounded tail fold was truncated; `packages/mcp/README.md` no longer documents track-metadata crash behavior. The core public surface adds `listCurrentPendingWaits` so `trst_resume` and operator wait-answer/watch surfaces share the cycle-aware pending-wait view; single-continuation resumes now emit the resumed branch's terminal `branch.statusChanged` event (so resumed runs keep branch summaries and wait metadata is cleared on done branches), and scheduler branches forward `getRunState` so persisted attempt budgets are honored. Continue/retry of pre-P1b parallel runs with no `branch.created` events is refused with `legacy_parallel_run_unsupported` and an explicit recovery message instead of a replay step-id drift.
- b366669: Fix the `trst_run_workflow` input transport defect found by the bug hunt.
  
  Workflow input is now staged to a private temporary file and passed to the CLI via `--input-file` instead of an inline `--input` argv entry. Payloads larger than the platform's per-argument ceiling (about 131 KB on Linux) previously made Node throw `spawn E2BIG` synchronously before the documented failure path; they now start normally, with no practical input-size ceiling. The staged file is created outside the run directory (0700 directory, 0600 file), passed as an absolute path, and removed once the run materializes, the child exits, or verification gives up.
  
  A synchronous spawn throw is converted into the documented `{ status: "failed", error: { code, message } }` result instead of rejecting with a raw error. A spawn that never happened reports neither `runId` nor `runDir`. Every `status: "failed"` result now carries `error.code` and `error.message` instead of a bare error string.
- 0add27f: One project/runs-root scope resolver for every surface. `resolveProjectScope` in core (exported with
  `ProjectScope`, `ResolveProjectScopeOptions`, `ProjectScopeRunsRootSource`,
  `TRAILSTEP_PROJECT_ROOT_ENV`) resolves the project root (env override, `.trailstep` marker, `.git`
  ancestor, then `package.json` ancestor) and the runs root from it; `TRAILSTEP_RUNS_ROOT` now resolves
  against the project root. `RunDirectoryContext.cwd` is renamed to `projectRoot`, and
  `resolveRunDirectory` returns `{ kind: "found" | "candidate" | "missing" }`.
  
  `@trailstep/cli` read/control commands (`runs`, `watch`, `output`, `answer`, `cancel`, `storage`) and
  config commands (`agents`, `providers`) now anchor on the resolved project root, matching
  `run`/`continue`/`retry`; running from a nested directory no longer creates or reads a second
  `.trailstep/` tree. `@trailstep/mcp` tools and the dashboard consume the same scope, so
  `TRAILSTEP_RUNS_ROOT` is honored by the dashboard too. MCP `trst_answer` and `trst_resume` now
  default their environment to `process.env` when no explicit `env` is supplied (matching
  `trst_watch` and `run_workflow`), so `TRAILSTEP_RUNS_ROOT`/`TRAILSTEP_PROJECT_ROOT` apply without
  extra wiring, and `trailstep mcp` anchors its startup legacy tool JSON cleanup, config layer, and
  resources on the resolved project root rather than the invocation cwd. The CLI's duplicated root/runs-root
  modules are deleted.
- 0add27f: Wait requests and answers now go through one core seam: `writeWaitRequest` persists `request.json` atomically, `readWaitRequest` safely reads the recorded request and its `outputSchema`, and `persistWaitAnswer` validates the answer against that schema before an atomic write. Both `trailstep answer` and `trst_answer` select their target through `resolveWaitAnswerTarget`, so schema-invalid answers are rejected before any file is written and event-supplied answer paths outside the run directory are refused. The public `writeWaitAnswerFile` helper is removed in favor of `persistWaitAnswer`.
- 49fb146: Make `trailstep watch --verbosity normal` usable for the default watch loop: repeated message text (for example the same delegate task shown under more than one step) is deduplicated while keeping the transition entry, per-message digest text is capped at 200 characters, and a terminal `workflow.completed` message is omitted from the digest when `output` already carries the result. Crash diagnostics now include `ownerPid` and `ownerAlive` when a readable `run.lock` exists, in both the machine JSON snapshot and human stop output. `brief` remains the default and recommended verbosity; CLI/MCP docs and tool guidance say so.
- Updated dependencies [6ffb5ce]
- Updated dependencies [6936e51]
- Updated dependencies [d2a04e3]
- Updated dependencies [d2a04e3]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [b68593f]
- Updated dependencies [ee0e38a]
- Updated dependencies [57ae516]
- Updated dependencies [28e385b]
- Updated dependencies [b68593f]
- Updated dependencies [2464169]
- Updated dependencies [f3f4330]
- Updated dependencies [0add27f]
- Updated dependencies [63668c9]
- Updated dependencies [d96339a]
- Updated dependencies [287322e]
- Updated dependencies [149207d]
- Updated dependencies [36b8e78]
- Updated dependencies [41d265a]
- Updated dependencies [41d265a]
- Updated dependencies [a913069]
- Updated dependencies [41d265a]
- Updated dependencies [b325d31]
- Updated dependencies [adaa8e2]
- Updated dependencies [0add27f]
- Updated dependencies [0add27f]
- Updated dependencies [afb8884]
- Updated dependencies [6fac905]
- Updated dependencies [7fbbe20]
- Updated dependencies [9f952e7]
- Updated dependencies [0add27f]
- Updated dependencies [49fb146]
  - @trailstep/core@0.11.0

## 0.5.0

### Minor Changes

- 5f379ec: `@trailstep/mcp` `trst_watch` is now a blocking wait-for-attention call: one call blocks until the run settles, needs an answer, new events arrive, or the budget expires, and it returns `started`, `in-progress`, `waiting`, `terminal` or `crashed`. The compact result carries whichever of `output`, `waits`, `failure`, `crash` or `progress` applies; a cancelled run may carry none of them. It adds the `maxWaitMs` and `waitFor` parameters and sanitizes control characters in progress notifications. State now comes from the shared `@trailstep/core` run-state classifier rather than a watch-local event scan: a stale run and a canonical `unknown` run are both reported `crashed`, with `crash.code` preserving the difference (`no-live-process` vs `unknown-run-state`), while an event-less run whose track reports a live owner stays `started`. A live run lock now outranks absent or unusable track evidence, so a run held by a live process is `started` or `in-progress` even when `track.json` is missing, malformed or oversized; `unknown` now means there is neither a live lock nor usable track evidence. The crash payload joins the classifier's diagnostic messages (for a stale run, the stale-owner message), so a pending cancellation stays visible next to the state reason, and a watch whose signal is already aborted returns its entry snapshot instead of a spurious crash. Crashed means the watch will not observe further progress, and a lock file left by a dead process whose pid was reused can still read as alive.
  
  With a progress token a call can block for up to 5 minutes, and the client may treat progress notifications as a keep-alive. Without one the call is capped at 25 seconds and returns a snapshot whose state depends on the run to call again, reported by `effectiveWaitMs`.
  
  `@trailstep/cli` `trailstep watch` now decides when to stop from that same classifier and its public watch projection instead of its own terminal/wait event scan: terminal, waiting and crashed (including canonical `unknown`) stop the stream, while started and in-progress keep streaming. A normal terminal event and a pending wait still stop silently with exit code 0. The abnormal cases are explicit: a stale run prints `Watch stopped: run crashed.` with the classifier's stale-owner reason and exits 2, while canonical `unknown` prints `Watch stopped: run state is unknown.` with the joined classifier reasons and exits 3. A cancellation request with no terminal event is no longer treated as terminal: with no live owner it classifies as `unknown`, so the watch prints the unknown and cancellation reasons together and exits 3; a waiting track with no pending wait still prints that no pending wait exists and exits 0. Classification happens before the `--no-follow` early return, so the documented exit codes also apply when only the events already on disk are printed. Stop reasons go to stderr so `--json` and `--jsonl` stdout stay event-only. Human, JSON and JSONL output, `--follow`/`--no-follow`, `--since beginning`, the poll interval and malformed-line reporting are otherwise unchanged, and a pending wait still prints the existing waiting line.
  
  `@trailstep/mcp` `trst_resume` now judges status in the current lifecycle cycle, matching the canonical classifier: a `workflow.cancelRequested` without a terminal event is not terminal, so resume reports `running` (never `waiting`) while the request is pending in the current cycle, and a request superseded by a later `workflow.resumed` or `workflow.retryStarted` no longer makes the reopened run look cancelled. The same cycle window keeps an older cycle's terminal event from overriding the resumed run's state.
  
  `@trailstep/core` exports one lifecycle-cycle rule plus `listPendingWaits` for the `waiting` state and `toPublicWatchRunState`, the five-state projection shared by MCP and CLI watch. `findLifecycleCycleStartIndex`, `selectCurrentLifecycleCycle` and `findLifecycleTerminalEvent` now live in one module and are used by the classifier, `runWorkflow`, run summaries, evidence queries and MCP resume, so `workflow.resumed` and `workflow.retryStarted` consistently reopen a run and an earlier cycle's terminal, cancellation or pending wait cannot decide its current state. `EvidenceDiagnosticCode` now includes `cancellation-pending`, derived from a module-level `EVIDENCE_DIAGNOSTIC_CODES` list that the evidence JSON-schema enum uses directly, so the classifier can mark a pending cancellation without changing the schema version. Core run summaries now select the terminal status and unresolved failure within the current cycle, and every other eventful run projects the shared classifier: a parked wait reports `active`, a dead owner `stale`, missing evidence `unknown`, and a recorded `step.failed` stays failure detail (including in "Recent failed runs") without flipping the status. A current-cycle `workflow.failed` still reports `failed`, and an event-less run whose track records `completed`, `failed` or `cancelled` keeps that status because the track is its only durable completion record. A run with a recorded step failure and no terminal event is therefore no longer archive/delete eligible: it stays hot until a terminal event or manual deletion. "Recent failed runs" now selects by the recorded unresolved failure inside its seven-day window rather than by `status === "failed"`, so a waiting or stale run with a recorded failure remains visible. The bounded evidence scan retains `workflow.resumed` and `workflow.retryStarted` so its state matches the classifier, and `inspectRunEvidence` additively exposes a `cycles` array with each cycle's reopen event, terminal/cancellation event and pending-wait count; superseded cycles remain inspectable rather than hidden. Because that projection changed, `RUN_EVIDENCE_QUERY_PROJECTOR_REVISION` is bumped from `2` to `3`.

### Patch Changes

- 8606842: Patch published runtime transitive security fixes.
  
  - Pin `fast-uri` to 3.1.9 via `ajv`: `@trailstep/core` depends on `ajv` directly, and `@trailstep/cli` / `@trailstep/mcp` pull the same `ajv` path transitively through `@modelcontextprotocol/sdk`.
  - Pin `body-parser` to 2.4.0 via `express`: `@trailstep/cli` / `@trailstep/mcp` pull it transitively through the MCP SDK `express` dependency.
  
  `deepmerge` 4.3.1 advisory remains visible with no patched release available; this changeset does not claim all vulnerabilities are gone. `vitest` and dashboard `vite`/svelte-plugin bumps are dev/build-only and do not trigger separate published bumps.
- Updated dependencies [5f379ec]
- Updated dependencies [267b15c]
- Updated dependencies [d26a2f9]
- Updated dependencies [8606842]
  - @trailstep/core@0.10.0

## 0.4.0

### Minor Changes

- 167b58e: Make MCP tools bounded, truthful, and crash-aware.
  
  - `trst_resume` no longer blocks for the whole continue. It spawns `trailstep continue` detached, waits only for bounded evidence that the continue began, and returns `{ resumed: true, status, background: true }`. Previously it awaited a multi-minute continue inside the MCP request, past the client's transport timeout, so a retrying agent started a **second** continue process on the same run directory — the concrete cause of the reported "1 in 5 runs hang" behaviour.
  - `trst_resume` derives `status` from the run's parsed event trail (`completed` / `waiting` / `cancelled` / `failed` / `running`) instead of substring-matching human-readable CLI output, which degraded silently on any wording change.
  - `trst_answer` with `continueAfterAnswer: true` now returns an `isError` tool result when the continue failed, instead of a success payload that left the calling agent watching a run that could not progress.
  - `trst_watch` gains a `crashed` state: no terminal event and no live holder of the run lock means nothing will ever append one, so an orchestrating agent can stop waiting. State is now classified from parsed events and the run lock rather than a regex over raw file text, which could match event-shaped text embedded in agent output. Runs parked on a durable wait correctly remain `in-progress`.
  - `readRunEventsSince` short-circuits when the trail has not grown. `trst_watch` previously re-read and re-decoded the entire `events.jsonl` every 50 ms, which was ~5 GB of reads per 25 s long-poll on a 10 MB trail and grew linearly with run length.
  - `trst_run_workflow` resolves the run directory the CLI actually created instead of predicting it, so a run-name collision no longer reports `started` against a stale directory from an earlier run.

### Patch Changes

- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
  - @trailstep/core@0.9.0

## 0.3.2

### Patch Changes

- cf75cb1: Share durable run-event readers and canonical JSON guards across core, CLI, and MCP.
  
  - Adds `readRunEventsSince` (plus `RunEventLineEntry` / `RunEventsReadState`) to `@trailstep/core` and routes `trailstep watch` and `trst_watch` through it: partial trailing lines wait for the next read, a shrunk/truncated file restarts from offset 0, and malformed or non-event lines are reported and skipped instead of aborting the watch. `trst_watch` keeps its byte-cursor long-poll contract and now validates event shape the same way the CLI does.
  - Adds `readPlainPayload` to `@trailstep/core` and uses it for all run-event payload reads (`replayCompletedSteps`, `replayToWaitingStep`, `replayToFailedStep`, `reattachInProgressStep`, `replayToCancelledStep`, `latestUnresolvedFailure`); removes the duplicated local helpers.
  - Makes `runs/wait-events` the single source for pending-wait lookup (`findLatestPendingWait`, `waitEventKey`); `replay-wait-events` re-exports instead of duplicating, and all call sites use the canonical `isRecord` / `isPlainObject` guards from `@trailstep/core`.
  - Replaces ~40 local `isRecord` / `isPlainObject` duplicates across `@trailstep/cli` (agent config, add/agents/answer/cancel/continue/doctor/input-template/output/providers/retry/run/runs/update/wait/watch/config/discovery/registry/validation) and `@trailstep/mcp` (`per_workflow`, `trst_answer`, `trst_watch`) with the canonical core guards; no behavior change except the stricter prototype-checked plain-object guard in scalar coercion.
  - Adds `resolveSubPromptAgentFiles` so sub-prompt runs share the same working-agent artifact file set (prompt/output/usage plus work/repair/attempts/stderr) instead of building it inline.
  - Removes the deprecated `core/load-order` re-export shim (implementation lives in `mcp/layered-mcp-loader`, still exported as `layeredMcpToolDirs` / `loadLayeredMcpToolDefinitions` with the `layeredDirs` / `load` aliases), the internal `runs/index` barrel (core index imports the run-directory / wait-event modules directly), and the unused `mcp/tools/index` barrel (server and index import the tool modules directly); drops the unexported `buildProviderWorkingPrompt` dead code.
- Updated dependencies [cf75cb1]
- Updated dependencies [cf75cb1]
  - @trailstep/core@0.8.0

## 0.3.1

### Patch Changes

- Updated dependencies [9fc5734]
  - @trailstep/core@0.7.0

## 0.3.0

### Minor Changes

- 65f6a96: Publish the MCP package with a declared public surface and complete npm
  metadata.
  
  The MCP package was published without an `exports` map, without `bugs` and
  `homepage` metadata, and without a `LICENSE` file in its tarball, and it was
  not covered by the repository's public-package checks - so none of that was
  caught before a release.
  
  - The package now declares its public entry point through `exports`, matching
    every other published TrailStep package. The `./package.json` subpath stays
    reachable, because the CLI resolves it to locate the `add-mcp` binary.
    BREAKING (minor, because the package is pre-1.0): deep imports such as
    `@trailstep/mcp/dist/tools/trst_watch.js` no longer resolve. Import from
    `@trailstep/mcp` instead.
  - The `bugs` and `homepage` metadata are now declared, and the tarball
    includes the `LICENSE` file the manifest already promised.
  - The package is now part of the public-package metadata check and the npm
    pack dry-run, so a packaging mistake fails CI instead of a release.
- 94788f4: Make the MCP server correct under real-world conditions.
  
  BREAKING (minor, because the package is pre-1.0): the legacy `run_workflow`
  module and the `runWorkflow` / `RunWorkflowResult` aliases were removed. Use
  `runWorkflowTool` and the `RunWorkflowToolOptions` / `RunWorkflowToolResult`
  types instead. The `run_workflow` TOOL itself is unchanged and still
  registered on the server.
  
  The MCP tools are thin adapters over the real CLI seams, and several of them
  were not correct:
  
  - `trst_watch` resolved runs under a hardcoded `<cwd>/.trailstep/runs` and
    ignored `TRAILSTEP_RUNS_ROOT`, so a run started under a custom runs root
    could not be watched by name. It now resolves the runs root the same way
    the rest of the system does.
  - `trst_run_workflow` reported `status: "started"` even when the background
    process never started. It now verifies that the run materialized and reports
    `status: "failed"` with an error when it did not.
  - The Windows path fallback spawned the CLI through `cmd.exe` with the
    `--input` JSON unquoted, which mangled the input. The fallback is now
    refused with a clear pointer to `TRAILSTEP_CLI_ENTRY`.
  - The watch cursor wrote its temp file to a path that collided between
    overlapping watch calls in one process, so two calls could clobber each
    other's cursor. The temp name is now unique per write.
  - `trst_resume` spawned the continue process without the caller's
    environment, so a caller-supplied `TRAILSTEP_RUNS_ROOT` or
    `TRAILSTEP_CLI_ENTRY` applied to resolution but not to the run.
  - `trst_answer` discarded the persisted-answer report when the follow-up
    continue failed. It now returns `persisted: true` together with the
    continue error, so the caller can tell the answer was saved.
- 51d35f5: Share the run-artifact helpers with the CLI instead of copying them.
  
  The MCP package cannot import the CLI package - the CLI already depends on the
  MCP package, so that would be a dependency cycle - which is why the shared
  helpers had been duplicated. They now live in `@trailstep/core`, next to the
  run-artifact layout they describe, and both the CLI and the MCP package use
  them.
  
  - The MCP package no longer carries its own copy of the wait-file helpers.
  - Wait-answer writes go through the shared atomic write, so an answer file is
    never observed half-written.
  - Run-name generation is unified. The CLI and the MCP now derive the same run
    name for the same workflow. Two visible differences remain, both noted
    because they change a name a caller sees:
    - a bundle reference (`pkg#workflow`) started through the MCP tool now
      yields `workflow-<timestamp>-<suffix>`, where the reference's export name
      is used rather than the whole `pkg-workflow` string;
    - for a direct file reference the MCP tool uses the file name, while the
      CLI uses the workflow's declared id. These differ only when a workflow
      file's name is not its declared id.
  - The two divergent CLI-entry resolvers in the MCP package (one reading
    `process.argv`, one walking up `node_modules`) are now one module with one
    resolution strategy. The Windows path fallback refusal is preserved.

### Patch Changes

- 94788f4: Make cancelled runs continuable and keep generated MCP tools in step with the
  workflows they describe.
  
  - A cancelled run can be continued again. The cancellation marker is consumed
    when the run is continued, so a cancelled run is no longer permanently
    unrunnable, and `trailstep cancel --clear` removes a pending cancellation
    without starting a run.
  - The CLI cancel command now creates events through the core helpers, so it
    emits conforming event ids and appends through the shared append path
    instead of a hand-rolled id and a raw append that could interleave with
    the live run. A cancelled run always reaches its terminal cancelled event.
  - `trailstep remove` now deletes the generated MCP tool JSON for the workflow
    it removes, and the MCP server skips per-workflow tool files whose workflow
    no longer resolves, so a removed workflow stops publishing a dead tool.
  - The MCP server reuses the core MCP config parsing instead of re-implementing
    it, which removes a source of drift between the two.
- 337eab6: Coerce stringified workflow input scalars and enrich the MCP tool descriptions.
  
  `@trailstep/core`: workflow input is now coerced against the workflow's own
  input schema before validation. A string that unambiguously matches the
  declared scalar type becomes that type -- a plain decimal becomes a `number`
  or `integer`, and exactly `true` / `false` becomes a `boolean` -- including in
  nested object properties and array items. Ambiguous strings (`"abc"`,
  `"25abc"`, `"1e5"`, `" 25 "`, `"yes"`) and schemas without a declared type are
  left untouched, so a genuinely invalid input still fails with the same
  `validation_failed` diagnostics. The coercion is opt-in at the workflow-input
  call site; the shared `jsonSchema()` / `assert()` validators used for agent
  step outputs and documents are unchanged. The coerced value is what the run
  persists, so a replayed or resumed run validates the same value.
  
  `@trailstep/mcp`: the `trst_run_workflow` description now says that a
  per-workflow tool (for example `trst_delegate` or `trst_take-it-away`) should
  be preferred when one exists, and the `trst_watch` description now says that
  the byte-offset cursor is persisted per run, that an unknown run id returns an
  error result instead of waiting, and how it pairs with `trst_run_workflow` and
  `trst_answer`. The server also sends `instructions` on initialize pointing at
  the `trailstep://instructions` resource.
  
  `@trailstep/sub-agents`: the delegate workflow descriptions (and the
  `delegateParallel` description) now say what the workflow does, what `mode`
  selects, that `maxTurns` bounds the number of turns, and that a delegate which
  needs a decision returns a question answered with `trst_answer` and continued
  with `trst_resume`. The generated per-workflow tool JSON takes its description
  from the workflow description, so the live tools pick this up. The shipped
  delegate skill files are built from `skillDescription` / `skillFocus` and are
  unchanged.
  
  `@trailstep/cli`: the pi MCP server description now points at the
  `trailstep://instructions` resource that documents the run -> watch -> answer
  -> resume loop.
  
  Behavior is otherwise preserved.
- Updated dependencies [3d3dc86]
- Updated dependencies [51d35f5]
- Updated dependencies [28e6560]
- Updated dependencies [3d3dc86]
- Updated dependencies [94788f4]
- Updated dependencies [51d35f5]
- Updated dependencies [337eab6]
- Updated dependencies [51d35f5]
- Updated dependencies [81a4942]
  - @trailstep/core@0.6.0

## 0.2.2

### Patch Changes

- Updated dependencies [805dbe9]
- Updated dependencies [69db9a9]
  - @trailstep/core@0.5.0

## 0.2.1

### Patch Changes

- a42b8b9: Lock `add-mcp` MCP registration to the resolved workflow scope and make the manual fallback robust. `trailstep init` and `trailstep add` now pass their resolved `--scope local|project|global` through to `offerMcpRegistration({ scope })`, so registration uses the same scope with no second WHERE prompt. Every manual fallback (`add-mcp` unresolvable, spawn failure, `ERR_TTY_INIT_FAILED`, or a declined local registration) now re-renders the printed `npx add-mcp` command with the resolved scope flags (`--gitignore` / `--global`) and the resolved server args. Headless `--yes` behavior is unchanged: no prompts, print the manual command, never spawn. `add-mcp` is promoted from a devDependency of `@trailstep/mcp` to a production dependency so published installs of `@trailstep/cli` can resolve the `add-mcp` bin entry (packaging trade-off: every `@trailstep/mcp` install now pulls in `add-mcp`; resolution walks cli -> `@trailstep/mcp` package root -> `add-mcp` and works even before `@trailstep/mcp`'s dist is built).

## 0.2.0

### Minor Changes

- 30edf9e: Per-workflow MCP tools with automatic generation and registration. Adding a workflow now generates `.trailstep/mcp/trst_<id>.json` (description plus input params from `defineWorkflow` input shape), refreshed on `trailstep update --workflows`; the MCP server publishes each workflow as its own tool by default, with `mcp.perWorkflowTools: false` falling back to a `trst_list` catalog alongside the generic `trst_run_workflow` / `trst_watch` / `trst_answer` / `trst_resume` toolkit. `trailstep init` and `trailstep add` auto-offer `add-mcp` registration of the `trailstep mcp` server (absolute `--project`, headless-safe manual fallback). The legacy `skill` field in `defineWorkflow` remains accepted for backwards compatibility.
- 4dba420: Robust MCP server as thin adapters over existing run/watch/answer/continue seams. The MCP package now runs a real Model Context Protocol server (low-level Server plus StdioServerTransport): `trst_run_workflow` returns real run ids immediately while the run continues detached in the background, `trst_watch` streams `events.jsonl` offsets with long-poll, `trst_answer` writes real wait files with branch disambiguation, and `trst_resume` continues runs; `trailstep://project` and `trailstep://instructions` resources included. `trailstep mcp --project <dir>` is the foreground server (no detached spawn, no stubs). Core `load-order` uses `os.homedir` with explicit project dir and local-over-project-over-global precedence, and the manifest working-provider timeout guard no longer throws when no timeout is set.

### Patch Changes

- Updated dependencies [30edf9e]
- Updated dependencies [4dba420]
  - @trailstep/core@0.4.0
