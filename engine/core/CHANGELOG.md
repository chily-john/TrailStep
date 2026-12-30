# @trailstep/core

## 0.11.0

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
- 1d83795: Core store/evidence/json/contracts hardening:
  
  - Archive manifest and payload writes are now atomic (same-directory temp file + rename), and archive manifest readers skip corrupt or unreadable entries with per-entry diagnostics instead of throwing, so storage status/plan/gc and pin scans remain usable when one archive entry is damaged.
  - `compileSchema.validate` now applies the same plain-object rule as `diagnostics` and `assert`, so arrays, `Date`s and class instances are rejected consistently.
  - Public surface closed over referenced contracts: exports `StartAgentHeartbeatOptions`, `AgentStepRequestConfig`, `TrailStepProviderFollowUpManifest`, `PolicyTierBag`, `TrailStepStorageConfig` and `ValidationDiagnostic` through `@trailstep/core`.
- 0add27f: `track.json` and `branches/<id>.json` are no longer written or read: the event trail is the single source of run state. `RunSummary.track` and `trackWarning` remain and are rebuilt from the fold; the public names `TrackSummary`, `BranchSummary`, `TrackStateSignal` and `readTrackStateSignal` are removed. `@trailstep/cli`'s cancel acquires the run write path under the lock, and `runs`/`watch` read the trail fold instead of a track snapshot. `@trailstep/mcp`'s `trst_watch` folds the trail and lock and no longer reads `track.json`. A run directory created before this release still classifies from its trail; its `track.json` is left untouched on disk.
  
  Classifier and contract re-baseline: non-empty lockless trails now classify `stale` (no-live-process) instead of `unknown`; a live track snapshot no longer implies an active owner. The 30-row contract matrix re-baselines 15 rows (`started-only-no-track`, `running-track-live`, `waiting-track`, `cancelled-resumed`, `failed-retried`, `wait-earlier-cycle-resumed`, `dangling-step-no-track`, `bare-cancel-no-track`, `bare-cancel-waiting-track`, `bare-cancel-superseded`, `cancel-after-resume`, `eventless-live-track`, `running-track-live-dead-lock`, `eventless-terminal-track`, `bare-cancel-malformed-track`), each carrying a reason note. The evidence query projector revision advances 4 -> 5 because `execution.coverage` now derives from the bounded event scan plus run-lock observation instead of a track read.
  
  Public surface and behavior details: `ClassifyRunStateOptions` drops `trackSignal`, `maxTrackBytes` and `signal`; `readRunEventsSince().text` is now delta-only (the text read since the cursor, not the whole file) and its doc comment says so; `StorageEligibilityCode` drops `eventless-terminal-track`, `track-missing` and `track-unreadable`, and `StorageTrackObservation` is always `missing`; `listRunSummaries` accepts `limits: { maxRuns, deadlineMs }` and surfaces `trackWarning` when its bounded tail fold was truncated; `packages/mcp/README.md` no longer documents track-metadata crash behavior. The core public surface adds `listCurrentPendingWaits` so `trst_resume` and operator wait-answer/watch surfaces share the cycle-aware pending-wait view; single-continuation resumes now emit the resumed branch's terminal `branch.statusChanged` event (so resumed runs keep branch summaries and wait metadata is cleared on done branches), and scheduler branches forward `getRunState` so persisted attempt budgets are honored. Continue/retry of pre-P1b parallel runs with no `branch.created` events is refused with `legacy_parallel_run_unsupported` and an explicit recovery message instead of a replay step-id drift.
- 287322e: Delete the dead `ProviderAdapter`/`ProviderSpec` provider contract and its `cli-runtime/catalog`
  door.
  
  **Breaking (pre-1.0) public surface removal.** `@trailstep/core` no longer exports
  `ProviderAdapter`, `ProviderSpec`, `ProviderWorkingRequest`, `ProviderWorkingInvocationSpec`,
  `ProviderWorkingRepairInvocationSpec`, `ProviderOutputSpec`, `ProviderOutputParsingMetadata`,
  `ProviderOutputStyle`, `ProviderPromptInputSpec`, `ProviderPromptFileReferenceStyle`,
  `ProviderInteractiveInvocationSpec`, `ProviderInteractiveRequest`,
  `ProviderManagedSessionPromptDelivery`, `ProviderModelOverrideSupport` or
  `ProviderThinkingOverrideSupport`. They described a core-owned adapter API that no longer exists:
  the CLI and the execution runtime consume the serializable `TrailStepProvider*Manifest` shapes
  (`TrailStepProviderManifest`, `TrailStepProviderWorkingManifest`,
  `TrailStepProviderInteractiveManifest`, `TrailStepProviderModelManifest`,
  `TrailStepProviderThinkingManifest`, `TrailStepProviderOutputManifest`,
  `TrailStepProviderPromptManifest`, `TrailStepProviderFollowUpManifest`), so every removed name had
  zero production consumers. Migration: read the resolved provider manifest
  (`config.providers[id].manifest`) and its capability blocks instead of an adapter object, and keep
  the adapter-specific argv or answer-repair knowledge in the consumer.
  
  Four live shapes keep their public names and their shapes, with a new home: `ProviderWorkingProcessRequest`,
  `ProviderWorkingProcessResult`, `ProviderWorkingRunner` and `ManagedSessionPromptInjectionMode` now
  live at rank 0 in `packages/core/src/contracts/process/process.types.ts`;
  `ProviderModelDiscoverySpec` and `ProviderModelDiscoveryOutputParser` now live with the provider
  manifest family in `packages/core/src/internal/providers/manifests/model-discovery.ts`. No runtime
  behaviour changes.
- 41d265a: Publish the accepted architecture charter into the target project, and add the core handle it needs.
  
  `@trailstep/core` gains `projectDirectory()` (re-exported by `@trailstep/authoring`): the absolute path of the project a run targets, resolved as `projectCwd ?? cwd ?? process.cwd()`, the same order run initialization uses. Workflows previously had no supported way to name the project root, so anything that had to write into the project had to guess it from an artifact path, which is wrong whenever `runsRoot` lives outside the project.
  
  `architectureCharter` now publishes on acceptance. After the human checkpoint accepts, a new deterministic `publish-accepted-artifacts` step copies the accepted set into `<project>/architecture/`: a generated `README.md` index with provenance and a generated-file marker, `charter.md`, `open-questions.md`, and `decisions/ARCH-00N.md`. The copies are byte-identical to the accepted run artifacts, so later agents and workflows can read the accepted architecture without the run directory, which is prunable runtime state. Agents stay read-only and nothing writes to the project before acceptance.
  
  Publishing is idempotent and guarded: a directory whose README carries the marker is replaced (`overwritten`), a directory the workflow did not generate is refused with `architecture_charter_publish_conflict` before anything is written, and no timestamps are emitted so an unchanged acceptance republishes identical bytes. The accepted output gains an additive, optional `architecture` field reporting the published paths plus the created/overwritten sets; outcomes recorded before this change remain valid. The checkpoint message now states that accepting writes `architecture/`, and the workflow, README, agent prompts and documentation no longer claim the target project is never written.
- adaa8e2: Residual cleanup for the CLI/MCP contract and workflow discovery:
  
  - Runtime `Schema` values must carry a plain-object `jsonSchema`: `defineWorkflow` rejects malformed input/inputShape schemas, and CLI/MCP machine consumption (`run`, `workflows list`, `workflows describe`) fails closed with stable `invalid_workflow_schema` instead of emitting `inputSchema: null`; CLI `input-template` fails closed with the same clear invalid-input-schema message (no machine JSON mode). Valid custom schemas that include `jsonSchema` keep working and `inputSchema` is always an object when `hasInputs: true`.
  - Catalog discovery tests cover local > project precedence, project namespace shadowing of global namespaces, reserved `project`/`global` layers, and skipping unresolved registered entries; unknown-ref suggestions now exclude entries whose targets fail resolution.
  - `@trailstep/mcp` exports its shared CLI-entry resolver (`resolveCliEntry`, `TRAILSTEP_CLI_ENTRY_ENV`), and `@trailstep/cli` uses it for background continue, removing the duplicate detector and the explicit-path normalization divergence; legacy `--resume` (including `--resume=value`) is rejected with no value and selects machine JSON mode regardless of `--json` order.
  - Documentation and pending release notes reflect the retired per-workflow MCP tool JSON generation, the watch normal `2`/`3` exit mapping to `structuredContent`, and the sandbox fixture uses the current authoring API.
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
- 0add27f: Run state now has one writer. `run-store/run-state` owns the fold, the lock-gated writer
  (`openRunState` requires the acquired run lock), the one branch-identity allocator and the attempt
  budget; the event trail gains the additive `branch.created` and `branch.statusChanged` types (union
  33 -> 35, `schemaVersion` unchanged) and records `branchKey` on `branch.created`. Behaviour fixed on
  the same seam: a waiting branch no longer stops the scheduler from dispatching queued siblings and a
  drained schedule never reports success with unrun queued branches (`invalid_schedule` names them); an
  answered-wait continue leaves unanswered siblings' wait requests untouched and shares one
  `isWaitAnswered` predicate; branch replay resolves by persisted `branchKey` instead of suffix
  arithmetic; attempt budgets are keyed by branch + step + occurrence so a looped step gets a fresh
  budget; `parallel(..., { concurrency })` rejects non-positive values; a writer whose lock nonce no
  longer matches fails with `run_state_writer_stale` instead of appending. New public names:
  `requestCancellation` (the CLI cancel path now calls it under the lock), `readInteractiveSessionProtocol`.
  The duplicate `attempt-history` module and the continuation branch-identity wrapper are deleted.
- afb8884: Storage archives now use standard gzip-compressed tar payloads at `<runsRoot>/.archive/<runId>.tar.gz`, written atomically with a sidecar manifest that records `payloadFormat: "tar.gz"` under archive manifest schema version 2. Restore checks the hot-run no-overwrite refusal first and then validates the sidecar manifest before touching staging or the archive, and extracts through staging with path-safety validation (rejecting absolute paths, `..` traversal, duplicates, symlinks/hardlinks, and device/FIFO/other entry types) and cleans staging on failure while preserving the no-overwrite refusal. Archive creation fails before writing or removing anything when a run directory contains a symlink, hardlinked file (nlink > 1), or other unsafe entry type, preserving the hot run and leaving no partial archive. The legacy JSON/base64 `.json.gz` payload writer, reader, fixtures and compatibility path were removed; legacy schema version 1 manifests are reported as unsupported and are not restorable. `@trailstep/core` adds the `tar` dependency for the archive codec, and CLI storage docs describe the new archive format.
- 6fac905: Automatic storage lifecycle sweeps now run from `trailstep run`, `trailstep open`, and `trailstep runs` when the lifecycle is enabled and the entry matches `runOn` (default all three). Each automatic trigger loads merged config through the existing loader, resolves policy in core, honors `enabled`, `runOn`, and `throttle` (default `1h`, `false` disables), takes a non-blocking `.trailstep/.storage-lifecycle.lock` published atomically from a complete owner JSON and released with an ownership-checked nonce comparison; dead-owner locks are reclaimed, malformed/unreadable locks only after a 5-second grace, a live-pid lock older than 24 hours is treated as stale (pid-reuse escape), and concurrent contention yields at most one handle/sweep. It records durable throttle state in `.trailstep/.storage-lifecycle.json` and delegates planning/applying to the same core `applyStorageLifecycle` path used by `trailstep storage gc`. Automatic cleanup failures warn on stderr and never fail the command or change `--json` stdout; explicit `storage gc` bypasses the throttle, uses the same lock, records explicit-gc state, and on live lock contention prints that the sweep was skipped (no actions applied, exit 0) while a lock acquisition error exits 1 with `storage_lifecycle_lock_error`. `@trailstep/core` exports the atomic lock acquisition/release helpers (`acquireStorageLifecycleLock`, nonce-checked `releaseStorageLifecycleLock`) and the stale-age/grace constants. `run-or-open` resolves its open branch through the one open command path so it never double-triggers.
  
  Every workflow run now creates a run-scoped scratch directory at `<projectRoot>/.trailstep/tmp/<runId>/` at initialization and ensures it exists on resume/retry/continue, with rollback cleanup for fresh runs when setup or lock acquisition fails. The absolute path is exposed as the reserved `TRAILSTEP_TMP_DIR` environment variable to every manifest single-phase, manifest two-phase work and format, custom-provider, interactive, and sub-prompt agent invocation and is enforced after provider environment merges so provider config cannot override it. Single-phase, two-phase work, interactive, and sub-prompt prompts include one normative instruction to write ephemeral/scratch files only under that path (not in the repository or other `.trailstep` directories), while the two-phase format prompt stays unchanged. `@trailstep/core` exports the shared tmp-path/env/prompt helpers (`TRAILSTEP_TMP_DIR_ENV`, `trailstepRunTmpDir`, `withTrailstepTmpDirEnv`, `trailstepScratchInstruction`, `withTrailstepScratchInstruction`), CLI skill/README and core README documents describe the auto trigger, lock/state, and runtime tmp behavior, and the skill's legacy `.trailstep/inputs` example now points at the opt-in `.trailstep/tmp/project/` path.
- 7fbbe20: Storage lifecycle config now uses `archiveAfter` (renamed from `compressAfter`, which is rejected with a diagnostic), adds a `tmp` retention block (`archiveAfter`/`deleteAfter`), validates `throttle` as a duration string or `false`, and resolves built-in defaults in core (`enabled: true`, run archive 7d/delete 30d, tmp 1d/2d, `runOn` run/open/runs, throttle 1h) so `planStorageLifecycle`/`applyStorageLifecycle`/`readStorageLifecycleStatus` apply the defaults when no config exists; per-field `false` and `enabled: false` opt out. `@trailstep/core` also exports the machine-local storage lifecycle state/lock path and persistence helpers (`storageLifecycleStatePath`, `storageLifecycleLockPath`, `read/writeStorageLifecycleState`, `read/writeStorageLifecycleLock`, `releaseStorageLifecycleLock`) for the registered `.trailstep/.storage-lifecycle.json` and `.storage-lifecycle.lock` artifacts. `trailstep storage` delegates to the core resolver, and `trailstep init` always writes the explicit default storage lifecycle block into the chosen scope without overwriting existing lifecycle values (the storage opt-in prompt is removed).
- 9f952e7: The core storage lifecycle planner/applier now plans and applies every storage class through one shared action list and best-effort apply path: run archive/delete, tmp archive/delete (`.trailstep/tmp` run-scoped, `project/`, and `reclaimed/*` entries with `.tar.gz` archives under `tmp/.archive`, active-owner/pinned/non-terminal guards, and age-preserving archived retention), stray `.trailstep` reclaim after the 1h grace window into `tmp/reclaimed/<timestamp>-<name>`, TrailStep-owned legacy MCP tool JSON prune, stale `.trailstep/mcp/.cursor/*.json` deletion, and terminal session hard-delete after 30 days (skipping `launching`/malformed records and obeying `enabled: false`). Shared watch-cursor record parsing/layout and agent-session record shape/parser/layout now live in `@trailstep/core` contracts, the MCP legacy prune routine moved to core with the CLI delegating to it, `applyStorageLifecycle` returns planned/applied actions plus per-action failures and warnings without aborting on failure, and `readStorageLifecycleStatus`/`trailstep storage status` report tmp/reclaim counts and pending action breakdown while `storage gc` renders the new actions, planned/applied lists, and failures. Cleanup sweeps fail closed on symlinked or non-directory `.trailstep` containers (tmp, tmp/.archive, tmp/reclaimed, mcp, mcp/.cursor, sessions and runs/.archive): unsafe containers are skipped with a warning instead of being traversed, apply refuses them, tmp owner eligibility and MCP cursor staleness are revalidated at apply time, reclaim never overwrites an existing destination, and MCP cursor cleanup retains cursors conservatively when an archive manifest is corrupt/unreadable, a cursor cannot be read, or a referenced run reappears.
- 0add27f: Wait requests and answers now go through one core seam: `writeWaitRequest` persists `request.json` atomically, `readWaitRequest` safely reads the recorded request and its `outputSchema`, and `persistWaitAnswer` validates the answer against that schema before an atomic write. Both `trailstep answer` and `trst_answer` select their target through `resolveWaitAnswerTarget`, so schema-invalid answers are rejected before any file is written and event-supplied answer paths outside the run directory are refused. The public `writeWaitAnswerFile` helper is removed in favor of `persistWaitAnswer`.

### Patch Changes

- 6ffb5ce: A `step.cancelled` now terminates the matching pending wait for answerability and continuation. `listPendingWaits` resolves a wait only when a later `step.cancelled` has the same `stepId` and branch identity, where an absent branch is the implicit root branch. Cancelling one parallel branch no longer resolves a same-id wait on another branch, and a cancellation never erases a wait that started after it. The scheduler now decorates `step.cancelled` with real branch provenance, and `trailstep cancel` emits one branch-attributed cancellation per pending wait instead of an unscoped cancellation for only the latest wait.
  
  A legacy `step.cancelled` without branch identity cannot be attributed to a parallel branch. `listPendingWaits` withholds that branch wait instead of resolving an arbitrary branch, and the new `listWaitCancellationAmbiguities` projection lets CLI and MCP answer report the ambiguity and refuse to write an answer. `trailstep answer` and `trst_answer` now evaluate waits in the current lifecycle cycle and report the legacy ambiguity instead of guessing.
  
  Behaviour change: a cancelled wait is no longer answerable or continuable. `trailstep cancel` followed by `trailstep continue` now clears the pending cancellation marker, then fails closed with `Run is not waiting`; recovery is through `trailstep retry`, which re-enters the cancelled step and parks on a fresh wait. The core cancellation integration test now proves this retry recovery path. Watch/classifier projections no longer present a cancelled or legacy-ambiguous wait as pending.
- d2a04e3: Run-lock acquisition is now atomic and fail-closed against concurrent callers: a fresh lock is published with an exclusive hard link, and stale-lock reclaim is serialized by a nonce-keyed claim file so only one reclaimer can replace a dead owner's lock. When reclaim claim contention occurs, a losing reclaimer re-reads and retries instead of returning `held` with the dead stale lock; `held` is only returned for a lock whose owner is observed live, and a stale lock blocked by an in-flight reclaim claim (for example a fresh torn claim) fails with an acquisition error rather than a false `run_already_active`. Lock format fields and the `run_state_writer_stale` nonce check are unchanged.
  
  `appendEvent` now detects a torn or unterminated trailing line before appending, isolates the fragment on its own line with a leading newline, and keeps the valid prefix byte-identical so the next event stays a readable standalone line.
  
  The bounded evidence scan now retains `step.cancelled`, so a wait cancelled by that event is no longer reported as pending by `inspectRunEvidence`, `listRunEvidence` or lifecycle-cycle wait counts. `RUN_EVIDENCE_QUERY_PROJECTOR_REVISION` moves from `5` to `6` because the emitted projection changes.
- d2a04e3: Wait ids that collide with `Object.prototype` keys (for example `toString` or `constructor`) are now treated as ordinary wait ids: they park until answered and only resolve from a recorded wait output instead of being silently satisfied by inherited properties.
  
  `step(...).do(...).wait(...)` is now rejected at compile time because `FluentStepFactory` no longer type-declares `wait`, and still throws `WaitAfterDoError` at authoring time as a runtime guard instead of parking a durable run that every later continue refuses; the runtime step-phase check rejects a hand-built wait phase after a do phase before emitting `wait.started`.
  
  When every working-agent target is exhausted, the aggregate `agent_target_exhausted` failure now carries `retryable: true` if the final target failure was transient (rate limit, timeout, unavailable provider, spawn error, or other canonical transient code), so automatic step retry triggers for transient provider failures while deterministic failures still fail on the first attempt. The inner per-target spawn retry loop runs only on a step's first attempt; later automatic step retry rounds dispatch each target once, so the layers do not multiply: a transient target is dispatched at most `spawnRetry.maxAttempts + (retry.maxAttempts - 1)` times (defaults: 4 + (2 - 1) = 5, not 4 × 2 = 8).
  
  Workflow working and interactive agent steps now resolve providers registered under the unified `providers` map even for `legacy-custom-provider` registrations without a matching `customProviders` entry (for example after `trailstep providers migrate`), as well as package providers. Manifest interactive launches now use `manifest.interactive.args` as the default argv and apply the manifest's string env values instead of always launching with only the prompt.
- 1d83795: Core execution fixes from the whole-system sweep:
  
  - Working-agent spawn failures now record the OS errno on `agent_provider_spawn_error` details (`spawnErrorCode`), so resource-exhausted spawn errors (`EAGAIN`, `EMFILE`, `ENFILE`, `ENOMEM`) reach the existing same-target backoff retry. Deterministic spawn errors such as `ENOENT` remain non-retryable.
  - Adapter agent steps receive the outer step cancellation/timeout signal, reject promptly when it aborts, ignore late `submit_output` calls, report workflow cancellation instead of running past it, keep a timeout verdict when a cooperative adapter resolves on abort, and never invoke the adapter for a pre-aborted signal.
  - Legacy `customProviders.<name>.env` and `.cwd` are applied to workflow working-agent and interactive-step child processes (env merged over the inherited environment, cwd resolved against the step execution cwd), matching standalone interactive launches.
- 1d83795: Dashboard, MCP, and Pi-provider sweep hardening:
  
  - Dashboard event reducer preserves the durable trail append order instead of re-sorting same-millisecond events by timestamp and random UUID, and the SSE stream route confines run directories through core's realpath run-identifier validation so a symlink inside the runs root cannot escape it. Core's new `resolveContainedRunArtifactPath` also confines realpaths of run artifacts (`events.jsonl`) to the canonical run directory, shared by core's event-log reads/writes, the dashboard SSE route, and MCP watch, so a symlinked `events.jsonl` inside a legitimate run directory is rejected.
  - Provider-pi's session reader no longer treats a header-only session as budget-exceeded when `maxEntries` is 1; a file with a following record still stops at the entry limit.
- b68593f: Core provider/config model fixes from the whole-system sweep:
  
  - Legacy `customProviders` entries and stored `legacy-custom-provider` manifests are normalised at parse time into the one typed manifest shape: literal env maps become `env.values` and `cwd` is a typed manifest field, so `env` no longer collides with the environment declaration shape.
  - The manifest working-agent provider now applies the manifest's `cwd` (resolved against the step execution cwd) and `env.values` (merged over inherited values) in both single-phase and two-phase working spawns, preserving migrated legacy provider cwd/env instead of silently dropping them.
  - `settings.retry` and `settings.spawnRetry` are validated at config parse time with diagnostics naming the full config path (including workflow-scoped settings).
  - Manifest `hooks` metadata is typed and validated; `extractOutput` only runs when `supported: true` (so `supported: false` disables extraction), and unknown hook names are dropped.
  - `spawnRetry` tiers now resolve each field independently (step > workflow > global), matching `retry` instead of treating a partial tier as a whole replacement.
  - `parseProviderUsageEvidenceRequest` preserves a declared `AbortSignal` instead of silently dropping it, and rejects non-AbortSignal values with a diagnostic.
- ee0e38a: Run-evidence coverage now follows what the query actually read, not what the state projection concluded. A complete event scan plus a readable track stays `complete` for `stale-owner`, `cancellation-pending` and other state diagnostics; those conclusions stay visible in `execution.diagnostics` without pretending a source was unreadable. A track that is provably absent is complete known absence, while a present but malformed, oversized or otherwise unreadable track keeps coverage `partial` even when the trail was read completely. Archive-backed evidence takes the archive reader's own coverage instead of downgrading a complete read because the classifier emitted a state diagnostic; manifest-only archived evidence remains `unknown`. `RUN_EVIDENCE_QUERY_PROJECTOR_REVISION` moves from `3` to `4` because the emitted projection changes; `schemaVersion` stays `1` because no field shape or meaning changed. Pending-wait caps, archive truncation, event byte/event/deadline budgets, result limits and aborts still downgrade coverage, and a missing or unreadable `events.jsonl` still reports `unknown`.
- 57ae516: Automatic storage retention is fail-closed on the event trail. `planStorageLifecycle`, `applyStorageLifecycle` and direct `archiveRun` authorize a hot-run archive/delete only from a new `assessStorageEligibility` result: a complete strict read of `events.jsonl` containing a current-cycle `workflow.completed`/`workflow.failed`/`workflow.cancelled` event, no pin, and ownership that is strictly observed as absent (missing lock or an assessable dead pid). Track snapshots are no longer read or required: a terminal run whose `track.json` is missing, malformed or unreadable is eligible, which widens the destructive gate compared with the earlier track-required rule (`StorageEligibilityCode` drops `eventless-terminal-track`, `track-missing` and `track-unreadable`; `StorageTrackObservation` is retained for shape compatibility and is always `missing`). Eventless trails, parked failures, waits, cancellation requests, reopened cycles, malformed/partial/unreadable trails, pinned runs and malformed/unreadable/unassessable locks produce no automatic action; direct archive refuses them with a diagnostic. Explicit `deleteRun` remains an operator action for non-terminal runs but now also refuses live, malformed, unreadable or unassessable lock ownership. The new `observeRunLock` seam keeps missing, malformed, unreadable, live, dead and unknown ownership distinct without widening the tolerant read-only `isRunLockLive`. Eligibility is still revalidated at the action boundary only as far as D4 can; the archive/delete race is not solved and remains D5 work. `trailstep storage gc` may therefore retain more legacy or inconsistent runs, and its usage text now says so.
- 28e385b: Live-validation defect fixes across the run-state classifier, CLI/MCP surfaces and flows:
  
  - Blocked outcomes are now reported through summaries and the status contract row instead of being dropped.
  - Runs with large trails and a live lock are classified correctly, and root workflowId is recovered from the head of the trail.
  - Workflow input templates and `exampleInput` now emit required-only, schema-valid values.
  - Wait answer hints are schema-valid and shell-quoted safely.
  - Machine-mode provider runs capture stderr and mirror it to the human stream, while machine warnings stay quiet.
  - Unknown workflow refs matched by the hash grammar now return workflow suggestions and input-template recovery hints.
  - The orchestrator description ref now resolves against the published architecture set.
- b68593f: Step timeouts now use a bounded settlement grace: when a step exceeds its timeout the abort signal still fires, the step's own cleanup is given a short window to record its terminal events, and the step then fails with `step_timeout`. A runner that ignores the abort signal no longer hangs the run past its deadline.
- 2464169: Hot evidence reads (`retrieveEvidence`, `inspectRunEvidence`, `resolveSourceLink`) now fail closed with `unsupported-source` when a run directory, hot artifact/event path, or `run.lock` resolves outside the canonical `runsRoot` or run directory through symlinks or fails path canonicalization (including symlink loops and permission errors). No archive fallback occurs on a hot containment rejection, no rejected path or raw error text is echoed, and `listRunEvidence` reports such real run directories as `unreadable` evidence with `unsupported-source` and no bytes exposed (symlinked run-directory entries are still skipped). In-root artifact, event, and run-directory symlinks remain readable with equivalent redacted output, while the hot preflight rejects reserved and escaping run-directory symlinks. `resolveContainedRunArtifactPath` gains an opt-in `{ canonical?: boolean }` return while preserving its default lexical path, and direct bounded readers now open once with `O_NOFOLLOW` where the platform provides it (POSIX), stat that descriptor, and fail closed on final-component symlinks. On Windows `O_NOFOLLOW` is unavailable, so final-component symlink rejection relies on the canonical preflight; the bounded-reader change also conservatively changes final-component symlink handling for archive manifest and storage-eligibility reads as an intentional side effect while their own containment remains a follow-up.
  
  Documented bounded residuals: a final-component `run.lock` swap race after preflight in `observeRunLock`, intermediate-directory/run-directory component swaps between canonicalization and open, archive container-directory containment, storage-eligibility event reads, and tail-reader containment.
- f3f4330: Parallel fail-fast track terminalization now aborts in-flight sibling branch execution and active agent/provider child processes, waits a bounded cancellation barrier before writing the workflow terminal event, and records paired `step.cancelled` events (with derived cancellation reason/source) for started steps. Provider spawn abort signals forward the caller's cancellation reason so direct provider calls preserve the workflow cancellation marker instead of a generic abort marker. Late sibling events, post-join stages, and split children are rejected by the terminal event/admission gates instead of appearing after `workflow.failed`; late in-process completions remain cancelled and discard their output.
- 63668c9: Fix two wait/resume defects found by the bug hunt.
  
  A failed check wait now emits `wait.failed` with the wait's `artifactPaths`, matching its `wait.started` and the input-wait failure. `waitEventKey` can resolve the parked wait instead of leaving a dead `wait.started` answerable and continuable.
  
  The provider manifest parser now rejects `working.followUp.supported: true` without `sessionIdFlag`, with a diagnostic and a one-line fix recipe, because the two-phase runner would resume a session id the CLI never pinned.
  
  Gemini declares `sessionIdFlag: "--session-id"`: gemini's `resolveSessionId` adopts an unknown `--session-id` as the new session's id, so phase 1 pins the id phase 2 resumes.
  
  Codex declares `followUp.supported: false`: `codex exec` has no id-pinning flag, so a codex working-agent step now runs the legacy single phase and completes instead of failing phase 2 against a nonexistent session.
- d96339a: Give the three tiered policies one parameterized tier bag, and merge the authoring/specifier/violation
  duplicate shapes.
  
  `ResolveRetryPolicyOptions`, `ResolveTimeoutPolicyOptions` and `ResolveSpawnRetryPolicyOptions` were
  three restatements of one shape — `{ global?, workflow?, step? }` — differing only in the untrusted
  payload type. The rank-0 contract now declares that bag once as `PolicyTierBag<TPolicy>`, and each
  policy module keeps its published `Resolve*Options` name as an alias of it. No public name, field, or
  precedence rule changed: the aliases resolve to the same three optional tiers, and a config that
  type-checked before still does.
  
  The private checker's `CollectedSpecifier` and `PackageSourceSpecifier` are now one type (the engine's)
  and `ExportSurfaceViolation`/`TsconfigViolation` are one `RepoShapeViolation` record. Neither name was
  published.
- 149207d: Give the working-agent spawn outcome one home and collapse three duplicate contract pairs.
  
  The spawn primitive moves beside the termination it composes, into the `agent-process` family
  (`spawn-outcome.ts`), and both target families reach it through the `agent-process` door instead of
  the custom-provider door. The spawn-failure shape is now pinned by tests: the primitive reports the
  OS condition (ENOENT, E2BIG) or a non-zero exit, and `spawnManifestPhase` classifies it into
  `agent_provider_spawn_error` / `agent_provider_timeout` with the same codes, messages and `details`
  members as before.
  
  Three contract duplicates now have one declaration each:
  
  - `RunContextEvent` is `Event` (same closed union), so an event type added to the trail can no longer
    be missing from what a step may emit.
  - `RunContextWorkingAgentProcessRequest` / `Result` / `Runner` are the working-agent process contract.
    The narrower copy hid `progress` and `stderr`, yet host runners were already handed a request
    carrying `progress`; the types now say what the runtime does.
  - The four `*UnsupportedVersionResult` evidence types share `UnsupportedVersionResult<TDiagnostic>`
    (`KindedUnsupportedVersionResult<T>` for envelopes that declare a `kind`). Every public type name,
    and its structural shape, is unchanged.
- 36b8e78: Give the durable wait record and the CLI spawn outcome one declaration each, and collapse five
  duplicate-shape pairs.
  
  `WaitResultDetails` (the public wait record a `waiting` result carries) is now the wait protocol's
  `WaitingWait` under its published name, and the private `InvocationWait` copy is gone; the runtime's
  waiting invocation carries `WaitingWait` directly. No public name or structural shape changed, and a
  persisted wait round-trips through `branches/<branchId>.json` with the same record.
  
  The CLI's MCP registration spawn request/result are the `command-contract` package command
  request/result (`PackageCommandRequest` / `PackageCommandResult`) under the names the registration
  flow reads them by. Registration already tolerated a missing `stderr`, so the seam behaves exactly
  as before; doctor's private `ArchCheckOutcome` keeps its own stricter shape because it is not a
  package command and the gate does not report it.
- 41d265a: Resume a wait answered on a parallel `.post()` join branch instead of rejecting it.
  
  A post-join wait continued through the single-continuation path was emitted without branch identity, so resume resolved it to `root`, missed the post-join pending wait, and fell into the retry path, failing with `retry_parallel_post_join_unsupported`. Such a wait now resumes through replay: wait events from a resumed post-join branch carry their `branchId`, branch wait metadata is refreshed on resume and park, and `replayToWaitingStep` accepts an explicit pending wait event and branch. Manually retrying a failed post-join branch remains rejected.
- a913069: Move watch-cursor and agent-session record filesystem persistence out of rank-0 contracts into the internal run-store owner.
  
  `persistWatchCursor`, `readPersistedWatchCursor` and `writeAgentSessionRecordArtifact` are now implemented in the internal run-store artifacts owner (`project-state-store.ts`) and re-exported through the artifacts front door, `api/runs.ts` and the package root. Public names and signatures are unchanged, and the durable formats and paths (`.trailstep/mcp/.cursor/<runKey>.json` and `.trailstep/sessions/<id>/session.json`) stay byte-compatible. The rank-0 `contracts/trailstep` modules keep only the pure record shapes, parsers, serializers and path layout.
- 41d265a: Treat provider rate limits as transient and keep research siblings when one branch fails.
  
  `@trailstep/core`: a provider CLI can exit `0` and still answer with a rate limit (pi writes a JSONL transcript whose final message has `stopReason: "error"` and a `429 … rate_limit_error`; Claude writes `is_error: true`). That answer used to be parsed as step output, so a transient limit surfaced as "failed output validation after 3 format attempts" and then `agent_target_exhausted`, burning every target. Working-agent output is now scanned narrowly for a provider error marker plus a rate-limit token, and a match is reported as `agent_provider_failed` with `details.rateLimited` and a message that names the limit. The format phase retries the same session with the existing bounded `spawnRetry` backoff without consuming a validation attempt or rewriting the repair prompt; a rate-limited work phase is retried on the same target with backoff; a persistent limit fails with a clear message and `agent_target_exhausted` now includes the last failure's code and message. `agent.attemptFailed` payloads and `attempts.json` records carry `rateLimited` for auditability.
  
  Parallel nodes returned from a step now keep their `options`: previously `failurePolicy: "all-settled"` (and any concurrency hint) returned from a step's `.do()` was silently dropped, so the join failed fast.
  
  `@trailstep/create-flows`: `architectureCharter` fans out one research branch per blocking evidence-answerable question with `failurePolicy: "all-settled"` (no fixed concurrency cap), so one failing or rate-limited branch no longer discards successful siblings or stops the run before `compile-research`. Compile keeps the resolved sibling answers and turns a blocking evidence question whose branch failed into a human confirmation question, carrying the branch's failure reason; the run therefore routes to discovery instead of skipping past an unanswered blocker. Unanswered non-blocking evidence questions stay open as before.
- b325d31: Redact untrusted parser input from unsupported-version diagnostics in the run-evidence and provider-evidence parsers. The `unsupported-version` messages now name only the expected kind and schema version constants instead of echoing the supplied `kind` and `schemaVersion`; the structured `kind`/`schemaVersion` fields returned in the parse result are unchanged.
- 49fb146: Make `trailstep watch --verbosity normal` usable for the default watch loop: repeated message text (for example the same delegate task shown under more than one step) is deduplicated while keeping the transition entry, per-message digest text is capped at 200 characters, and a terminal `workflow.completed` message is omitted from the digest when `output` already carries the result. Crash diagnostics now include `ownerPid` and `ownerAlive` when a readable `run.lock` exists, in both the machine JSON snapshot and human stop output. `brief` remains the default and recommended verbosity; CLI/MCP docs and tool guidance say so.

## 0.10.0

### Minor Changes

- 5f379ec: `@trailstep/mcp` `trst_watch` is now a blocking wait-for-attention call: one call blocks until the run settles, needs an answer, new events arrive, or the budget expires, and it returns `started`, `in-progress`, `waiting`, `terminal` or `crashed`. The compact result carries whichever of `output`, `waits`, `failure`, `crash` or `progress` applies; a cancelled run may carry none of them. It adds the `maxWaitMs` and `waitFor` parameters and sanitizes control characters in progress notifications. State now comes from the shared `@trailstep/core` run-state classifier rather than a watch-local event scan: a stale run and a canonical `unknown` run are both reported `crashed`, with `crash.code` preserving the difference (`no-live-process` vs `unknown-run-state`), while an event-less run whose track reports a live owner stays `started`. A live run lock now outranks absent or unusable track evidence, so a run held by a live process is `started` or `in-progress` even when `track.json` is missing, malformed or oversized; `unknown` now means there is neither a live lock nor usable track evidence. The crash payload joins the classifier's diagnostic messages (for a stale run, the stale-owner message), so a pending cancellation stays visible next to the state reason, and a watch whose signal is already aborted returns its entry snapshot instead of a spurious crash. Crashed means the watch will not observe further progress, and a lock file left by a dead process whose pid was reused can still read as alive.
  
  With a progress token a call can block for up to 5 minutes, and the client may treat progress notifications as a keep-alive. Without one the call is capped at 25 seconds and returns a snapshot whose state depends on the run to call again, reported by `effectiveWaitMs`.
  
  `@trailstep/cli` `trailstep watch` now decides when to stop from that same classifier and its public watch projection instead of its own terminal/wait event scan: terminal, waiting and crashed (including canonical `unknown`) stop the stream, while started and in-progress keep streaming. A normal terminal event and a pending wait still stop silently with exit code 0. The abnormal cases are explicit: a stale run prints `Watch stopped: run crashed.` with the classifier's stale-owner reason and exits 2, while canonical `unknown` prints `Watch stopped: run state is unknown.` with the joined classifier reasons and exits 3. A cancellation request with no terminal event is no longer treated as terminal: with no live owner it classifies as `unknown`, so the watch prints the unknown and cancellation reasons together and exits 3; a waiting track with no pending wait still prints that no pending wait exists and exits 0. Classification happens before the `--no-follow` early return, so the documented exit codes also apply when only the events already on disk are printed. Stop reasons go to stderr so `--json` and `--jsonl` stdout stay event-only. Human, JSON and JSONL output, `--follow`/`--no-follow`, `--since beginning`, the poll interval and malformed-line reporting are otherwise unchanged, and a pending wait still prints the existing waiting line.
  
  `@trailstep/mcp` `trst_resume` now judges status in the current lifecycle cycle, matching the canonical classifier: a `workflow.cancelRequested` without a terminal event is not terminal, so resume reports `running` (never `waiting`) while the request is pending in the current cycle, and a request superseded by a later `workflow.resumed` or `workflow.retryStarted` no longer makes the reopened run look cancelled. The same cycle window keeps an older cycle's terminal event from overriding the resumed run's state.
  
  `@trailstep/core` exports one lifecycle-cycle rule plus `listPendingWaits` for the `waiting` state and `toPublicWatchRunState`, the five-state projection shared by MCP and CLI watch. `findLifecycleCycleStartIndex`, `selectCurrentLifecycleCycle` and `findLifecycleTerminalEvent` now live in one module and are used by the classifier, `runWorkflow`, run summaries, evidence queries and MCP resume, so `workflow.resumed` and `workflow.retryStarted` consistently reopen a run and an earlier cycle's terminal, cancellation or pending wait cannot decide its current state. `EvidenceDiagnosticCode` now includes `cancellation-pending`, derived from a module-level `EVIDENCE_DIAGNOSTIC_CODES` list that the evidence JSON-schema enum uses directly, so the classifier can mark a pending cancellation without changing the schema version. Core run summaries now select the terminal status and unresolved failure within the current cycle, and every other eventful run projects the shared classifier: a parked wait reports `active`, a dead owner `stale`, missing evidence `unknown`, and a recorded `step.failed` stays failure detail (including in "Recent failed runs") without flipping the status. A current-cycle `workflow.failed` still reports `failed`, and an event-less run whose track records `completed`, `failed` or `cancelled` keeps that status because the track is its only durable completion record. A run with a recorded step failure and no terminal event is therefore no longer archive/delete eligible: it stays hot until a terminal event or manual deletion. "Recent failed runs" now selects by the recorded unresolved failure inside its seven-day window rather than by `status === "failed"`, so a waiting or stale run with a recorded failure remains visible. The bounded evidence scan retains `workflow.resumed` and `workflow.retryStarted` so its state matches the classifier, and `inspectRunEvidence` additively exposes a `cycles` array with each cycle's reopen event, terminal/cancellation event and pending-wait count; superseded cycles remain inspectable rather than hidden. Because that projection changed, `RUN_EVIDENCE_QUERY_PROJECTOR_REVISION` is bumped from `2` to `3`.

### Patch Changes

- 267b15c: A new run now writes its `track.json` before its final directory is published, so event-less runs are classifiable from creation. Run identifiers pass through one canonical core validator at creation, resolution, retry/continue/cancel/answer/resume and every storage operation; it rejects empty, dot/dot-dot and trailing-dot/space aliases, reserved `.staging`/`.archive` entries at any depth, and mutating bare names that escape the runs root. Those rejections surface as typed `run_name_invalid` and `run_name_reserved` failures, which the CLI renders as messages for creation, retry, cancel-by-path and storage commands. A run with a live `run.lock` is never planned or mutated for archive/delete. Staging stays in the reserved `.staging` directory: only aged `run-*` entries created by TrailStep are reclaimed, never one holding `events.jsonl` or `track.json`, and a legacy run at `.staging` itself is preserved and remains readable by explicit path. Long run names no longer hit staging path limits.
- d26a2f9: Run-identifier validation no longer applies a polynomial regular expression to caller-supplied names. The reserved-entry check, bare-name normalisation and alias-path comparison trim trailing dots and spaces with a linear scan instead of `/[. ]+$/u`, so a long run of dots or spaces can no longer stall run creation, resolution or storage operations. The accepted and rejected identifiers are unchanged.
- 8606842: Patch published runtime transitive security fixes.
  
  - Pin `fast-uri` to 3.1.9 via `ajv`: `@trailstep/core` depends on `ajv` directly, and `@trailstep/cli` / `@trailstep/mcp` pull the same `ajv` path transitively through `@modelcontextprotocol/sdk`.
  - Pin `body-parser` to 2.4.0 via `express`: `@trailstep/cli` / `@trailstep/mcp` pull it transitively through the MCP SDK `express` dependency.
  
  `deepmerge` 4.3.1 advisory remains visible with no patched release available; this changeset does not claim all vulnerabilities are gone. `vitest` and dashboard `vite`/svelte-plugin bumps are dev/build-only and do not trigger separate published bumps.

## 0.9.0

### Minor Changes

- 167b58e: Add a per-run execution lock and make process death observable.
  
  - New `run.lock` artifact (`acquireRunLock` / `releaseRunLock` / `readRunLock` / `isRunLockLive`, exported from `@trailstep/core`) guarantees only one process drives a run directory. Liveness is decided by pid, so a lock left behind by a SIGKILL, OOM or power loss is broken automatically instead of bricking the run. The lock is released on every exit path including `waiting`, so a later `continue` can resume.
  - `runWorkflow` now fails with `run_already_active` instead of executing a second concurrent driver over the same `events.jsonl`, `state.json` and agent artifacts. This is what previously happened when an MCP client retried a `trst_resume` whose blocking continue had outlived the transport timeout.
  - `failWorkflow` and `cancelWorkflow` tolerate an event-append failure, so the real failure always reaches the caller instead of being replaced by a persistence error.
  - The CLI bin now attaches `unhandledRejection` / `uncaughtException` handlers and a `.catch()` on `main()`. Previously an unexpected rejection killed the process silently, leaving the event trail with no terminal event and every observer reporting "in progress" forever.
- 167b58e: Make agent heartbeats report real liveness and add an opt-in stall timeout.
  
  - `step.progress` heartbeats now report wall-clock elapsed time plus `outputBytes`, `msSinceLastOutput`, `pid` and `exited` from a shared `AgentProgressTracker`, instead of a self-incremented counter that looked healthy while a provider CLI was wedged. Existing `data.heartbeat` / `data.elapsedMs` keys are unchanged.
  - New `agent.stalled` event (emitted at most once per attempt) when a configured `stallTimeout` elapses with no child output and no exit.
  - New opt-in `stallTimeout` setting, resolvable at global / workflow / step scope with step > workflow > global precedence and validated like `timeout`. There is deliberately no built-in default: existing workflows are unaffected.
  - The stall timeout only observes and reports in this release. It does not abort the attempt; `onStall` is the hook a future change can wire to termination.

### Patch Changes

- 167b58e: Terminate agent child processes reliably before continuing.
  
  - New shared `terminateChildProcessTree` (awaited everywhere it is used) replaces three divergent fire-and-forget copies. On Windows the `taskkill /T /F` child is awaited; on POSIX the process group gets `SIGTERM` and is escalated to `SIGKILL` after a grace period. Previously a timed-out step rejected immediately and the replacement agent could start while the previous one was still running, so both wrote `output.json` and the step failed with an unretryable `agent_output_invalid_json`.
  - All agent child processes are tracked in a live-children registry and killed from a `process.once("exit")` hook, so a killed or crashed runner no longer orphans agents against an abandoned run directory.
  - Timeout paths wait (bounded) for the child to exit before throwing, so the caller's next action never races a live process.
  - `AgentAdapter` requests gain an optional `AbortSignal`, and `submit_output` results are now recorded per round instead of into one shared variable. A slow first round can no longer satisfy the second round's structured-output request. No default adapter timeout is introduced.
- 167b58e: Make global / project / local config scopes actually compose.
  
  - Config scopes now deep-merge with a single `mergeConfigScopes` implementation. Previously only `agents` was deep-merged, so a project `settings.timeout` deleted a global `settings.retry`, and a local `workflows.<id>.agents.<role>` deleted every other role for that workflow in the project and global scopes. Arrays still replace wholesale; `undefined` never overrides; `null` deliberately clears.
  - `trailstep agents <workflow>` now uses the same merge as the runtime. It previously used a third, deeper merge and would list roles the runtime would never see, which made configuration bugs very hard to diagnose. The output also gains a `Sources:` block naming which scope supplied each configured entry, and a new test asserts the display and `resolveAgentTargets` agree.
  - One malformed config file no longer breaks every command. A global or project config that cannot be read or parsed is reported through `configErrors` (and on stderr by `run`, `continue` and `retry`) instead of throwing, so the remaining scopes still apply.
  - The workflow registry is read through the same loader as the rest of the config, instead of a second, independently merged user-registry path. `workflowRegistry` is the canonical key; the legacy `workflows` string leaves that `trailstep add` still writes keep resolving for one release.
  - New project-root discovery (`resolveProjectRoot`): `TRAILSTEP_PROJECT_ROOT` if set, else the invocation directory when it already has a `.trailstep` directory, else the nearest ancestor with `.git`, else the nearest ancestor with `package.json`, else the invocation directory. `run`, `continue` and `retry` resolve config, the workflow registry and run artifacts at that root while agents keep running in the invocation directory. Running a workflow from a nested directory previously created a second `.trailstep/` tree there and silently ignored the project's config and runs root. **If you have stray `.trailstep/` directories in subdirectories, delete or move them.**
- 167b58e: Make the run event trail crash-tolerant and stop ignoring project config.
  
  - `readRunEvents` now skips and reports malformed or non-event-shaped JSONL lines instead of throwing. A torn line from a crash mid-append previously made a run permanently unresumable, uncontinuable and unretriable; recovery now replays the rest of the trail. Accepts an optional `{ report }` callback.
  - `appendEvent` serializes appends per `events.jsonl` in-process, so parallel branches, the agent heartbeat and the CLI cancel command can no longer interleave into a torn line.
  - Removes the unused `persistEvents`, which rewrote the whole trail with a non-atomic `writeFile`.
  - The generated `.trailstep/.gitignore` now lists run artifacts (`runs/`, `.archive/`, `sessions/`, `worktrees/`, `tmp/`, `inputs/`, `mcp/`, `config-local.json`, `run.lock`, `*.tmp`) instead of a blanket `*`. The previous body ignored `.trailstep/config.json`, so a fresh project silently failed to commit its shared config. A legacy generated file is repaired in place; a hand-edited one is never rewritten.
- 167b58e: Make MCP tools bounded, truthful, and crash-aware.
  
  - `trst_resume` no longer blocks for the whole continue. It spawns `trailstep continue` detached, waits only for bounded evidence that the continue began, and returns `{ resumed: true, status, background: true }`. Previously it awaited a multi-minute continue inside the MCP request, past the client's transport timeout, so a retrying agent started a **second** continue process on the same run directory — the concrete cause of the reported "1 in 5 runs hang" behaviour.
  - `trst_resume` derives `status` from the run's parsed event trail (`completed` / `waiting` / `cancelled` / `failed` / `running`) instead of substring-matching human-readable CLI output, which degraded silently on any wording change.
  - `trst_answer` with `continueAfterAnswer: true` now returns an `isError` tool result when the continue failed, instead of a success payload that left the calling agent watching a run that could not progress.
  - `trst_watch` gains a `crashed` state: no terminal event and no live holder of the run lock means nothing will ever append one, so an orchestrating agent can stop waiting. State is now classified from parsed events and the run lock rather than a regex over raw file text, which could match event-shaped text embedded in agent output. Runs parked on a durable wait correctly remain `in-progress`.
  - `readRunEventsSince` short-circuits when the trail has not grown. `trst_watch` previously re-read and re-decoded the entire `events.jsonl` every 50 ms, which was ~5 GB of reads per 25 s long-poll on a 10 MB trail and grew linearly with run length.
  - `trst_run_workflow` resolves the run directory the CLI actually created instead of predicting it, so a run-name collision no longer reports `started` against a stale directory from an earlier run.
- 167b58e: Harden the parallel scheduler and retry classification.
  
  - The continuation-array scheduler no longer swallows a thrown branch. Previously a `persistBranch` or runtime failure rejected a non-awaited promise chain after the outer promise may already have resolved, which could report a track as completed while a branch had actually failed. A thrown branch now produces a `branch_failed` terminal result and still unblocks the scheduler's worker accounting; a thrown error that already carries a structured failure (such as the scheduler's own step-budget guard) keeps that code instead of being flattened.
  - The `maxSteps` guard throws `TrailStepFailureError` with code `max_steps_exceeded` and structured details instead of a bare `Error` that surfaced as `step_execution_failed`.
  - `step.attemptFailed` now reports `agentDispatches`, the cumulative number of provider dispatches a step has caused, making retry amplification (step retries × fallback targets × format attempts × spawn retries) visible. No cap is imposed and no retry default changed: the format-phase budget stays at 3 attempts, and measuring amplification before bounding it is deliberate — a cap chosen without data would either be useless or break legitimate long-running retries.
  - Five output-corruption codes (`agent_output_invalid_json`, `agent_output_unreadable`, `agent_provider_output_invalid`, `interactive_output_invalid`, `interactive_output_incomplete`) are now retryable under the default `retryOn: "transient"`. They are frequently caused by a race (truncated write, competing writer) rather than a deterministic schema violation, and a genuine schema violation still fails on the retry. `validation_failed`, `agent_target_exhausted` and every unknown code remain permanent.
  - Resume-integrity failures now use structured failure codes (`resume_replay_invalid_phase_order`, `resume_replay_missing_step_output`, `resume_replay_missing_do_phase`) with an actionable `details.hint`, instead of bare developer-facing `Error` messages.
- 167b58e: Fix Windows provider spawns and make JSON extraction brace-safe.
  
  - `resolveCliCommandForSpawn` now reads the Node entrypoint out of pnpm-generated `.cmd` shims (`"%~dp0\..\pkg\cli.js" %*`), not just npm's (`"%dp0%\..\pkg\cli.js" %*`). pnpm shims previously fell through to `cmd.exe /c`, which re-parses the argument list, so any prompt containing `&`, `|`, `<`, `>`, `^`, `%` or `!` was reinterpreted by the shell. The failure was content-dependent and looked intermittent.
  - A `.cmd` shim whose entrypoint cannot be resolved now throws a clear error instead of silently launching through `cmd.exe`. Provider CLIs must be resolvable to a Node entrypoint; the `--project`/prompt argv is never handed to a shell.
  - New `extractJsonObject` in `@trailstep/core` extracts the first balanced JSON object using a real scanner that tracks string literals and escapes and tries ```json fenced blocks first. It replaces the previous "slice from the first `{` to the last `}`" logic in both the envelope parser and the manifest output writer, which produced unparseable output whenever model prose contained an extra brace.
  - `extractEnvelopeText` (raw-text capture mode) continues to return the agent's answer verbatim and deliberately does not use the extractor.

## 0.8.0

### Minor Changes

- cf75cb1: Enable durable continue and retry for answered parallel-track waits.
  
  - `runWorkflow` continue on a run whose root start is a parallel track now resolves answered parallel branches via persisted branch answers (`findAnsweredParallelBranches`, now exported from `@trailstep/core`); with no answered branch yet it re-parks on the pending wait instead of failing, and with an answered branch it resumes that branch through branch-scoped replay.
  - Check waits are self-evaluating: a continue with no answered branch but a pending `check` wait resumes that branch so the check re-runs, while input waits park answer-less on the pending wait.
  - Branch-scoped wait resumes resolve the waiting step node out of the workflow start continuation tree (parallel nodes, continuation arrays, derived branch ids, invoked-workflow branches) and replay from that node (`ResumeWaitOptions.startNode`, `replayCompletedSteps({ startNode })`); the first answered branch replay is reused for the `workflow.resumed` emit instead of replaying twice, and a branch-scoped replay failure surfaces as resume validation instead of being silently skipped.
  - A branch parking into `waiting` no longer cancels its sibling branches on the same track (parallel-track and root-continuation-array schedulers), so multiple branches can hold durable waits concurrently.
  - `findLatestPendingWait` is branch-aware (`findLatestPendingWait(events, branchId)`); events without a branch belong to the implicit root branch.
  - `trailstep continue` (and `answer --continue`) gates on answered parallel branches first, mirroring the runtime: once a split-track branch has its answer artifact, continue resumes it instead of gating on the latest pending wait's missing answer.
  
  Also removes the deprecated `@trailstep/authoring` `defineWorkflowOriginal` re-export shim (the authoring package now re-exports `defineWorkflow` from `@trailstep/core` directly).
- cf75cb1: Share durable run-event readers and canonical JSON guards across core, CLI, and MCP.
  
  - Adds `readRunEventsSince` (plus `RunEventLineEntry` / `RunEventsReadState`) to `@trailstep/core` and routes `trailstep watch` and `trst_watch` through it: partial trailing lines wait for the next read, a shrunk/truncated file restarts from offset 0, and malformed or non-event lines are reported and skipped instead of aborting the watch. `trst_watch` keeps its byte-cursor long-poll contract and now validates event shape the same way the CLI does.
  - Adds `readPlainPayload` to `@trailstep/core` and uses it for all run-event payload reads (`replayCompletedSteps`, `replayToWaitingStep`, `replayToFailedStep`, `reattachInProgressStep`, `replayToCancelledStep`, `latestUnresolvedFailure`); removes the duplicated local helpers.
  - Makes `runs/wait-events` the single source for pending-wait lookup (`findLatestPendingWait`, `waitEventKey`); `replay-wait-events` re-exports instead of duplicating, and all call sites use the canonical `isRecord` / `isPlainObject` guards from `@trailstep/core`.
  - Replaces ~40 local `isRecord` / `isPlainObject` duplicates across `@trailstep/cli` (agent config, add/agents/answer/cancel/continue/doctor/input-template/output/providers/retry/run/runs/update/wait/watch/config/discovery/registry/validation) and `@trailstep/mcp` (`per_workflow`, `trst_answer`, `trst_watch`) with the canonical core guards; no behavior change except the stricter prototype-checked plain-object guard in scalar coercion.
  - Adds `resolveSubPromptAgentFiles` so sub-prompt runs share the same working-agent artifact file set (prompt/output/usage plus work/repair/attempts/stderr) instead of building it inline.
  - Removes the deprecated `core/load-order` re-export shim (implementation lives in `mcp/layered-mcp-loader`, still exported as `layeredMcpToolDirs` / `loadLayeredMcpToolDefinitions` with the `layeredDirs` / `load` aliases), the internal `runs/index` barrel (core index imports the run-directory / wait-event modules directly), and the unused `mcp/tools/index` barrel (server and index import the tool modules directly); drops the unexported `buildProviderWorkingPrompt` dead code.

## 0.7.0

### Minor Changes

- 9fc5734: Wire the agent heartbeat into agent-backed step execution and emit `step.progress` heartbeats for long-running steps.
  
  - `startAgentHeartbeat` (interval from `TRAILSTEP_AGENT_HEARTBEAT_INTERVAL_MS`, default 60s, `0` disables) is now wired into the agent step dispatch seam: it starts before dispatch and stops in a `finally` around the working-agent command / adapter step execution, so it clears on success, failure, and abort.
  - Long-running agent steps now emit best-effort `step.progress` heartbeat events so agents and people watching a workflow run know the step is still alive; interactive-mode steps are intentionally excluded (they already emit their own session events).
  - `startAgentHeartbeat` and `AgentHeartbeat` are exported from `@trailstep/core`.
  
  No changes to workflow authoring APIs or persisted event schemas.

## 0.6.0

### Minor Changes

- 51d35f5: Complete the cancellation lifecycle: the cancel marker is a pending request, not
  a record.
  
  - The runtime consumes the cancel marker when it honours a cancellation. A run
    that ends cancelled no longer leaves a `cancel.json` behind, so a later
    cancel, continue, or retry can tell "requested but not yet acted on" from
    "already honoured and the run is over". The event trail
    (`workflow.cancelRequested` + `workflow.cancelled`) remains the record.
  - A cancelled run can be retried. `trailstep retry <workflow-ref> <run>` on a
    cancelled run consumes the pending cancellation and re-executes the step the
    cancellation interrupted instead of failing with "no latest unresolved
    failure". The retry reports its target through a `workflow.retryStarted` event
    that carries the cancelled step and the cancellation event it replaces.
  - `trailstep retry` clears a pending cancellation for the run it targets, the
    same way `trailstep continue` does, and reports waiting and cancelled retry
    results instead of treating them as failures.
  - `trailstep cancel` reports the run's real terminal status: a failed run is
    reported as already failed (not already completed), and a stale marker left
    behind by an already honoured cancellation never turns an already cancelled
    run back into a "cancellation requested" report.
- 3d3dc86: Add canonical shared guards and the TrailStep directory-name constant.
  
  `@trailstep/core` now exports `isRecord`, `isPlainObject`, `isNodeError` and
  `errorMessage` from a single canonical module (`packages/core/src/json/guards.ts`)
  plus the `TRAILSTEP_DIR_NAME` constant (`.trailstep`) from the run-storage
  module. The package internals were de-duplicated to use these exports instead
  of the previously duplicated local helper copies, and the scattered `.trailstep`
  path literals now use the shared constant. This is a behavior-preserving
  refactor: the strict "plain object" definition (object, not `null`, prototype
  `Object.prototype` or `null`) is now the single canonical one.
- 94788f4: Make run artifacts durable under concurrent access.
  
  BREAKING (minor, because the package is pre-1.0): the `deferEngineInit`
  export was removed. It was a no-op that was never called; use the runtime's
  own initialization instead.
  
  - Run state, global state, branch state and track artifacts are now written
    atomically (temp file in the same directory plus a rename), so a reader
    never observes a partially written document. The CLI wait-answer write
    used by `trailstep answer` is atomic in the same way.
  - A replace-rename on Windows fails with `EPERM` while another process holds
    the target open. The runtime's own wait poller and the dashboard both read
    the answer file while it is being written, so a concurrent reader could
    turn the write into a hard failure. The rename now retries with a longer
    bounded backoff.
  - The queued run-state and global-state writes no longer swallow a
    persistence failure. Each failure surfaces exactly once to the caller that
    triggered it, a failed read is retried instead of poisoning the queue, and
    a reporting failure can no longer deadlock the queue.
  - The vestigial `deferEngineInit` export and the legacy MCP `run_workflow`
    re-export were removed.
- 51d35f5: Harden the remaining unguarded parses, swallowed promises and failure inspection.
  
  - `@trailstep/core` now exports `isFailureLikeError` and `readFailureCode` from
    the failure contract, so consumers no longer hand-roll duplicate
    failure-shape checks.
  - Step control and interactive agent execution no longer discard a detached
    promise rejection. Abort and cancellation rejections stay quiet, while an
    unexpected failure is reported (injectable via `onUnexpectedError`).
  - `trailstep watch` reports and skips malformed or torn event lines instead of
    aborting the watcher.
- 81a4942: Make automatic step retry transient-only.
  
  Automatic step retry now re-runs a step only when its failure is classified as
  transient (`step_timeout`, `agent_provider_unavailable`, `agent_provider_failed`,
  `agent_provider_spawn_error`, `agent_provider_timeout`, or a failure explicitly
  marked retryable). Every other failure — including new failure codes that are
  not on the transient allowlist — is permanent and fails on the first attempt
  with the same event trail as before. A `step.attemptFailed` event is emitted
  only when a retry actually follows.
  
  The retry policy gains an optional `retryOn?: "transient" | "always"` setting
  (step > workflow > global, default `"transient"`) so a step, workflow, or
  global configuration can opt into retrying every failure.

### Patch Changes

- 3d3dc86: Break the import cycles in the authoring, provider-catalog and CLI registry
  layers.
  
  `@trailstep/core` now keeps mutually recursive type declarations in a single
  leaf module each — the agent step request config moved next to the agent
  adapter contract (`contracts/agents/agent-adapter.types.ts`), the workflow
  invocation node moved next to the `Workflow` contract
  (`authoring/workflow/workflow.types.ts`), and the durable run `Event` and the
  interactive process contract moved into `contracts/events/event.types.ts` and
  `contracts/process/interactive-process.types.ts`. `@trailstep/cli` extracts the
  shared registry vocabulary into
  `internals/workflow-registry/workflow-registry.types.ts` and the path-shaped
  reference check into `internals/workflow-reference/direct-file-reference.ts`,
  so the workflow registry and workflow resolution modules no longer import each
  other. This is a behavior-preserving refactor: the public API of both packages
  is unchanged and no runtime behavior changed.
- 28e6560: Agents now load the project's context files by default, and the user can
  control the whole execution (hygiene) block from the TrailStep config.
  
  `@trailstep/core` changes the default execution block from
  `contextFiles: "project-only"` to `contextFiles: true`. `"project-only"` was
  misleading on every provider CLI that has no project-only flag: `pi
  --no-context-files` disables AGENTS.md/CLAUDE.md discovery entirely, so the
  value that claimed to restrict context to the project actually removed it. An
  agent with an execution block now loads the project's context files unless it
  opts out, and the value stays available for providers that do offer a
  project-only flag.
  
  `@trailstep/core` also adds `settings.execution` to the TrailStep config, both
  globally (`settings.execution`) and per workflow
  (`workflows.<id>.settings.execution`). The block has the same shape as
  `AgentExecutionConfig` (`tools`, `skills`, `mcp`, `extensions`, `contextFiles`)
  and is merged field by field with the agent role's own block: step execution >
  per-workflow config > global config > role, per field. A config block that
  names only `contextFiles` therefore changes only that field and leaves the
  role's other fields alone; an explicit `false` or `[]` overrides a
  lower-precedence value. An invalid config block fails fast with a
  config-scoped diagnostic before any provider process is spawned, and no block
  anywhere still means "render no hygiene args at all".
  
  `@trailstep/sub-agents` no longer pins `contextFiles` in the delegate's lean
  execution block, so a delegate turn inherits the framework default and reads
  the repository's own `AGENTS.md` / `CLAUDE.md` instead of disabling context
  discovery. The rest of the lean block is unchanged: `--no-skills`, `--no-mcp`
  and `--no-extensions` are still rendered, and all tools stay available.
  
  Behavior is otherwise preserved.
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
- 51d35f5: Split the remaining large modules into focused ones, and align the CLI's
  official-provider capability metadata with the provider package manifests.
  
  `@trailstep/core` splits the resume replay
  (`runtime/resume/replay-to-waiting-step/`) into the replay entry point, the
  wait-event helpers, and the waiting-step phase prefix replay. The resume
  behavior and the emitted event trail are unchanged.
  
  `@trailstep/cli` splits `commands/update/update-command.ts`,
  `internals/mcp-tools/mcp-registration.ts` and
  `commands/agents/agents-setup-wizard.ts` into focused modules (preflight
  scanning, recommended config, dependency install, MCP server command, agent
  target detection, add-mcp request, manual fallback text, scope prompts, named
  agent flow, workflow role flow). The public behavior, prompts and help output
  are unchanged.
  
  The provider package manifest is the single source of truth for a provider
  CLI's capabilities. The CLI's `officialProviderSpecFor()` table now mirrors it
  (model support, model discovery, thinking support and thinking levels), the Pi
  provider manifest declares its `pi --list-models` discovery spec, and a new
  `official-providers` test pins the agreement between the CLI table and the
  `@trailstep/provider-*` manifests.

## 0.5.0

### Minor Changes

- 805dbe9: Add opt-in lean `execution` context (`AgentExecutionConfig`, `resolveAgentExecutionConfig`, `DEFAULT_AGENT_EXECUTION`) on agent steps and workflow roles, rendered through provider `hygiene` capability mappings into `{{tools}}`, `{{skills}}`, `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` argv templates. Wire hygiene placeholders into all four provider manifests (pi, claude, codex, gemini), default every delegate workflow to the lean context, and document flag splitting plus the `project-only` collapse on CLIs without a dedicated project-only flag.
- 69db9a9: Retry transient working-agent spawn failures with exponential backoff instead of burning the agent target chain. Windows process-level deaths (e.g. `0xC0000142` `STATUS_DLL_INIT_FAILED`) and resource-exhausted spawn errors are now classified as transient: the format phase is retried in the same session (never re-running Phase 1 work) and failing targets are retried before falling back, with growing jittered delays (default 4 attempts, 2s base, x3, 60s cap) configurable via `settings.spawnRetry`. Failures are now visible the moment they happen: new `agent.attemptFailed` events, an incremental `attempts.json` audit trail per step, and captured spawn `stderr.txt` artifacts. Track state records `ownerPid` so runs left `running` by a dead runner are reported as orphaned instead of silently active.

## 0.4.0

### Minor Changes

- 30edf9e: Per-workflow MCP tools with automatic generation and registration. Adding a workflow now generates `.trailstep/mcp/trst_<id>.json` (description plus input params from `defineWorkflow` input shape), refreshed on `trailstep update --workflows`; the MCP server publishes each workflow as its own tool by default, with `mcp.perWorkflowTools: false` falling back to a `trst_list` catalog alongside the generic `trst_run_workflow` / `trst_watch` / `trst_answer` / `trst_resume` toolkit. `trailstep init` and `trailstep add` auto-offer `add-mcp` registration of the `trailstep mcp` server (absolute `--project`, headless-safe manual fallback). The legacy `skill` field in `defineWorkflow` remains accepted for backwards compatibility.

### Patch Changes

- 4dba420: Robust MCP server as thin adapters over existing run/watch/answer/continue seams. The MCP package now runs a real Model Context Protocol server (low-level Server plus StdioServerTransport): `trst_run_workflow` returns real run ids immediately while the run continues detached in the background, `trst_watch` streams `events.jsonl` offsets with long-poll, `trst_answer` writes real wait files with branch disambiguation, and `trst_resume` continues runs; `trailstep://project` and `trailstep://instructions` resources included. `trailstep mcp --project <dir>` is the foreground server (no detached spawn, no stubs). Core `load-order` uses `os.homedir` with explicit project dir and local-over-project-over-global precedence, and the manifest working-provider timeout guard no longer throws when no timeout is set.

## 0.3.0

### Minor Changes

- 40871ed: Branch-scoped parallel wait-continue (Gaps 3+4) with branch-keyed parallel waits (Gaps 1+2).
  
  Gaps 1+2 (c0d78f5): decorateBranchEvent decorates wait.started/satisfied/failed with branchId+stepIndex on split tracks; waitEventKey/findPendingWaitsById/waitEventBranchId branch-aware with root fallback; trailstep answer accepts --branch and errors on ambiguous bare answers.
  
  Gaps 3+4 (594ac0b): replayToWaitingStep extended with optional branch scope {branchId, stepIndex} and readBranchRunState hydration; run-workflow.ts isWaitContinue replaces blanket guard with routing — resumes every waiting branch having recorded answer.json through root-continuation-array-scheduler restore (mirror retry path ~L971, never rebuild); unanswered branches stay waiting; done/failed/cancelled siblings never re-execute; CLI command.types.ts usageText documents --branch.
  
  Verification: core 389 tests pass; new co-located tests added; full E2E verified (delegate v4); regression verified clean (non-parallel paths unchanged); build green.
- 40871ed: Delegate skill descriptions updated to more direct/aggressive language; core working-agent prompts switched to two-phase architecture (work without output shape, then same-session format/reformat with output schema).
  
  Sub-agents (`packages/sub-agents/src/delegate/workflow.ts` + `delegate-parallel/workflow.ts`): all delegate skill descriptions (`delegate`, `delegateExplore`, `delegateSimpleExplore`, `delegateArchitectPlanner`, `delegateReview`, `delegateImplement`, `delegateQuickImplementor`, `delegateSmartImplementor`, `delegateRelentlessDebugger`, `delegateSchemaFormatter`, `delegateParallel`) rewritten from passive "Use as a sub-agent for..." to directive/conditional "Use when you need..." / "Read-only exploration that summarizes findings without editing files." / "When instructions are already concrete..." etc. Skill descriptions and skill focus fields now include explicit parallel recommendations ("If you have 2+ independent tasks, use trst-delegate-parallel instead of calling this sequentially.").
  
  Core (`packages/core/src/agent-execution/working-agent/prompts/build-two-phase-prompts.ts` + artifacts + tests): new two-phase working-agent prompt architecture. Phase 1 (`buildWorkPrompt`) embeds the original prompt with zero mention of output files, JSON, or schemas — avoiding the long-turn domain-JSON problem. Phase 2 (`buildFormatPrompt`) is a pinned same-session follow-up that asks the agent to reformat its last answer to exactly one JSON object matching the strict output schema; includes validation error feedback when needed. New artifact paths: `workFile` (`work.txt`) and `repairPromptFile` (`repair-prompt.md`). Tests verify that work prompts contain the original prompt but no JSON/schema references, and format prompts include the stringified schema, require a single JSON object, and omit validation sections when no errors exist.

### Patch Changes

- 8e8bbe8: Fix Windows npm-shim spawning and bare `trailstep add` specs: working/custom/interactive provider commands and Pi model discovery now resolve `.cmd` shims to their Node entrypoint under `shell: false` (no-op on other platforms); bare npm specs like `@trailstep/create-flows` default to `@latest`, reusing the installed bundle when already present.

## 0.2.0

### Minor Changes

- 4465267: Add callback/check `.wait(...)` phases with `wait.done(...)` and `wait.pending(...)` helpers, durable pending metadata, and continue-time polling.
- aecaf30: Add durable workflow cancellation with `trailstep cancel <runNameOrRunDir>` and cancelled runtime results/events.
- 432547d: Add ambient immutable workflow input helpers, CLI input flags/setters, input templates, and final output printing.
- f6013f5: Add ordered durable `.wait(...)` phases for manual input pauses, including wait artifacts, wait events, waiting workflow results, and CLI answer guidance.
- 796d814: Add the imperative `notify` authoring API with durable progress, warning, and artifact events rendered by the CLI.
- 763827d: Add ordered `.display(...)` runtime phases that emit durable `step.display` events and render in the CLI terminal logger.
- 71f0ffe: Add the parallel-track runtime: track-scoped `globalState` with atomic branch storage, branch lifecycle and cleanup, track retry filters, and post continuations backing parallel delegate fan-out.
- 05fcb88: Publish provider-agnostic runtime support, provider package registration flows, and official provider packages.
- db93d74: Align the shared agent pool across packages (`planner`, `explorer`, `quick-implementor`, `smart-implementor`, `debugger`, `reviewer`, `expert`, `formatter`, plus `generalist` with demanding-model fallback), extend `trailstep agents explain` to workflow routing (`namespace/name`), re-apply missing package `recommendedConfig` additively on `trailstep update` (never overwriting user values), surface `trailstep doctor` drift warnings, and emit a compact agent routing progress note for working-agent steps.
- 64ba8ae: Add project/execution cwd separation for workflow runs and step-level cwd overrides.

### Patch Changes

- 7c4875c: Resolve workflow agent roles from top-level agents with matching role names before falling back to size/default mappings.

## 0.1.1

### Patch Changes

- ba31526: Improve public README documentation, getting-started guidance, and npm package positioning.
