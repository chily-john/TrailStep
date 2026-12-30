# @trailstep/cli

## 0.12.0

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
- b68593f: CLI surface fixes from the 2026-12-14 sweep discuss set:
  
  - `trailstep watch` classifies state incrementally: event bytes are tailed from the last cursor and the shared classifier result is reused while neither the trail nor `run.lock` nor its owner's pid liveness changed, so idle polls no longer rescan the accumulated trail every 50 ms and a dead lock owner still settles as crashed (exit 2).
  - Stored provider registrations preserve `env.values` when `env.required`/`env.optional` declarations coexist instead of replacing the environment block.
  - Bundle package entrypoint resolution now shares workflow discovery's `exports` > `module` > `main` > `./index.js` fallback so module-only and index-defaulted workflow packages resolve consistently.
  - Interactive `trailstep workflows` rename overwrite now removes the colliding entry from the other scope in the same config transaction.
  - Package entrypoint resolution has one shared exports resolver (nested `import`/`default`/`node` conditions included) and the dead `freshImport` bundle option is removed.
  - `trailstep doctor` reports every failed deprecation scan target on stderr and exits non-zero instead of reporting a clean result.
  - Provider manifest parsing uses core's `parseTrailStepProviderManifest` directly; the dead 270-line snapshot parser and unsafe cast fallback are removed. The named legacy parser remains only for stored `legacy-custom-provider` registrations.
- afb8884: Storage archives now use standard gzip-compressed tar payloads at `<runsRoot>/.archive/<runId>.tar.gz`, written atomically with a sidecar manifest that records `payloadFormat: "tar.gz"` under archive manifest schema version 2. Restore checks the hot-run no-overwrite refusal first and then validates the sidecar manifest before touching staging or the archive, and extracts through staging with path-safety validation (rejecting absolute paths, `..` traversal, duplicates, symlinks/hardlinks, and device/FIFO/other entry types) and cleans staging on failure while preserving the no-overwrite refusal. Archive creation fails before writing or removing anything when a run directory contains a symlink, hardlinked file (nlink > 1), or other unsafe entry type, preserving the hot run and leaving no partial archive. The legacy JSON/base64 `.json.gz` payload writer, reader, fixtures and compatibility path were removed; legacy schema version 1 manifests are reported as unsupported and are not restorable. `@trailstep/core` adds the `tar` dependency for the archive codec, and CLI storage docs describe the new archive format.
- 6fac905: Automatic storage lifecycle sweeps now run from `trailstep run`, `trailstep open`, and `trailstep runs` when the lifecycle is enabled and the entry matches `runOn` (default all three). Each automatic trigger loads merged config through the existing loader, resolves policy in core, honors `enabled`, `runOn`, and `throttle` (default `1h`, `false` disables), takes a non-blocking `.trailstep/.storage-lifecycle.lock` published atomically from a complete owner JSON and released with an ownership-checked nonce comparison; dead-owner locks are reclaimed, malformed/unreadable locks only after a 5-second grace, a live-pid lock older than 24 hours is treated as stale (pid-reuse escape), and concurrent contention yields at most one handle/sweep. It records durable throttle state in `.trailstep/.storage-lifecycle.json` and delegates planning/applying to the same core `applyStorageLifecycle` path used by `trailstep storage gc`. Automatic cleanup failures warn on stderr and never fail the command or change `--json` stdout; explicit `storage gc` bypasses the throttle, uses the same lock, records explicit-gc state, and on live lock contention prints that the sweep was skipped (no actions applied, exit 0) while a lock acquisition error exits 1 with `storage_lifecycle_lock_error`. `@trailstep/core` exports the atomic lock acquisition/release helpers (`acquireStorageLifecycleLock`, nonce-checked `releaseStorageLifecycleLock`) and the stale-age/grace constants. `run-or-open` resolves its open branch through the one open command path so it never double-triggers.
  
  Every workflow run now creates a run-scoped scratch directory at `<projectRoot>/.trailstep/tmp/<runId>/` at initialization and ensures it exists on resume/retry/continue, with rollback cleanup for fresh runs when setup or lock acquisition fails. The absolute path is exposed as the reserved `TRAILSTEP_TMP_DIR` environment variable to every manifest single-phase, manifest two-phase work and format, custom-provider, interactive, and sub-prompt agent invocation and is enforced after provider environment merges so provider config cannot override it. Single-phase, two-phase work, interactive, and sub-prompt prompts include one normative instruction to write ephemeral/scratch files only under that path (not in the repository or other `.trailstep` directories), while the two-phase format prompt stays unchanged. `@trailstep/core` exports the shared tmp-path/env/prompt helpers (`TRAILSTEP_TMP_DIR_ENV`, `trailstepRunTmpDir`, `withTrailstepTmpDirEnv`, `trailstepScratchInstruction`, `withTrailstepScratchInstruction`), CLI skill/README and core README documents describe the auto trigger, lock/state, and runtime tmp behavior, and the skill's legacy `.trailstep/inputs` example now points at the opt-in `.trailstep/tmp/project/` path.
- 7fbbe20: Storage lifecycle config now uses `archiveAfter` (renamed from `compressAfter`, which is rejected with a diagnostic), adds a `tmp` retention block (`archiveAfter`/`deleteAfter`), validates `throttle` as a duration string or `false`, and resolves built-in defaults in core (`enabled: true`, run archive 7d/delete 30d, tmp 1d/2d, `runOn` run/open/runs, throttle 1h) so `planStorageLifecycle`/`applyStorageLifecycle`/`readStorageLifecycleStatus` apply the defaults when no config exists; per-field `false` and `enabled: false` opt out. `@trailstep/core` also exports the machine-local storage lifecycle state/lock path and persistence helpers (`storageLifecycleStatePath`, `storageLifecycleLockPath`, `read/writeStorageLifecycleState`, `read/writeStorageLifecycleLock`, `releaseStorageLifecycleLock`) for the registered `.trailstep/.storage-lifecycle.json` and `.storage-lifecycle.lock` artifacts. `trailstep storage` delegates to the core resolver, and `trailstep init` always writes the explicit default storage lifecycle block into the chosen scope without overwriting existing lifecycle values (the storage opt-in prompt is removed).
- 9f952e7: The core storage lifecycle planner/applier now plans and applies every storage class through one shared action list and best-effort apply path: run archive/delete, tmp archive/delete (`.trailstep/tmp` run-scoped, `project/`, and `reclaimed/*` entries with `.tar.gz` archives under `tmp/.archive`, active-owner/pinned/non-terminal guards, and age-preserving archived retention), stray `.trailstep` reclaim after the 1h grace window into `tmp/reclaimed/<timestamp>-<name>`, TrailStep-owned legacy MCP tool JSON prune, stale `.trailstep/mcp/.cursor/*.json` deletion, and terminal session hard-delete after 30 days (skipping `launching`/malformed records and obeying `enabled: false`). Shared watch-cursor record parsing/layout and agent-session record shape/parser/layout now live in `@trailstep/core` contracts, the MCP legacy prune routine moved to core with the CLI delegating to it, `applyStorageLifecycle` returns planned/applied actions plus per-action failures and warnings without aborting on failure, and `readStorageLifecycleStatus`/`trailstep storage status` report tmp/reclaim counts and pending action breakdown while `storage gc` renders the new actions, planned/applied lists, and failures. Cleanup sweeps fail closed on symlinked or non-directory `.trailstep` containers (tmp, tmp/.archive, tmp/reclaimed, mcp, mcp/.cursor, sessions and runs/.archive): unsafe containers are skipped with a warning instead of being traversed, apply refuses them, tmp owner eligibility and MCP cursor staleness are revalidated at apply time, reclaim never overwrites an existing destination, and MCP cursor cleanup retains cursors conservatively when an archive manifest is corrupt/unreadable, a cursor cannot be read, or a referenced run reappears.

### Patch Changes

- 6ffb5ce: A `step.cancelled` now terminates the matching pending wait for answerability and continuation. `listPendingWaits` resolves a wait only when a later `step.cancelled` has the same `stepId` and branch identity, where an absent branch is the implicit root branch. Cancelling one parallel branch no longer resolves a same-id wait on another branch, and a cancellation never erases a wait that started after it. The scheduler now decorates `step.cancelled` with real branch provenance, and `trailstep cancel` emits one branch-attributed cancellation per pending wait instead of an unscoped cancellation for only the latest wait.
  
  A legacy `step.cancelled` without branch identity cannot be attributed to a parallel branch. `listPendingWaits` withholds that branch wait instead of resolving an arbitrary branch, and the new `listWaitCancellationAmbiguities` projection lets CLI and MCP answer report the ambiguity and refuse to write an answer. `trailstep answer` and `trst_answer` now evaluate waits in the current lifecycle cycle and report the legacy ambiguity instead of guessing.
  
  Behaviour change: a cancelled wait is no longer answerable or continuable. `trailstep cancel` followed by `trailstep continue` now clears the pending cancellation marker, then fails closed with `Run is not waiting`; recovery is through `trailstep retry`, which re-enters the cancelled step and parks on a fresh wait. The core cancellation integration test now proves this retry recovery path. Watch/classifier projections no longer present a cancelled or legacy-ambiguous wait as pending.
- d2a04e3: `trailstep open <provider>` now resolves providers registered under the unified `providers` config map (including legacy custom providers moved there by `trailstep providers migrate`) and opens them through the same interactive target model as `customProviders`. Manifest-provided interactive args and env are applied for registered providers, and providers that exist but do not declare interactive support now fail with a clear "not openable" error instead of claiming the name does not exist.
  
  `trailstep update` now scopes recommended-config re-application to the requested update scope: a bare/global update no longer writes project or local workflow `recommendedConfig` additions into `.trailstep/config.json`, a `--project` update no longer writes global-scope recommendations into `~/.trailstep/config.json`, and `--workflow=<ref>` only applies recommendations for the requested workflow's package instead of every registered package.
- 0add27f: Config writes now go through one transactional seam: read the three scopes tolerantly, mutate, validate the merged config with core's `parseTrailStepConfig`, write with `atomicWriteJson`, and restore captured scope bytes if a later scope write fails (rollback is best-effort and not crash-atomic). Commands no longer overwrite corrupt scope files with empty placeholders: unreadable or malformed scopes outside the target are reported as `trailstep: ignoring ...` instead of crashing raw-config commands, while a mutating command whose target scope itself is unreadable now exits non-zero, names the offending file, and leaves it untouched instead of reporting a successful write.
  
  Behavior fixes riding on the same seam:
  
  - `trailstep providers migrate` now keeps refused legacy `customProviders` entries in place instead of deleting them, and its diagnostics say entries were kept in place. Valid legacy entries are migrated even when a refused entry is preserved; because refused entries keep the pre-existing unparsable legacy shape, the command writes the migration without re-validating those preserved entries (the pre-state was already unparsable).
  - `trailstep providers add` rejects an id that already exists in the target scope or conflicts with a legacy `customProviders.<id>` before writing, so it can no longer leave a config that fails to load.
  - Agent rename rewrites references and the renamed entry in one three-scope transaction, so a failed write cannot leave references pointing at a name that was never created. Only agent-entry arrays are rewritten; unrelated `ref` keys are untouched.
  - The workflow registry reads only the canonical `workflows` key; the legacy `workflowRegistry` reader is deleted, so entries written under `workflows` are no longer hidden when an old `workflowRegistry` key exists.
  - `trailstep add` validates every namespace and registration name (including explicit `--name`/`--namespace`) and composes `path#export` targets without duplicating the export suffix; interactive workflow rename validates the new namespace as well as the name.
- d301890: `trailstep continue` now includes a retry hint on its single-line `Run is not waiting` error when the run failed, was cancelled, or was interrupted mid-step, pointing at `trailstep retry <workflow-ref> <runName>`.
- 1d36f1d: `trailstep output` now reads only the run's current lifecycle cycle. `workflow.resumed` and `workflow.retryStarted` start a new cycle, so a reopened run no longer returns an earlier cycle's `workflow.completed` output or terminal message, and its error status is not inherited from an earlier completion, failure or pending wait. When the current cycle has no final output, the error status reports the current cycle's `completed`, `failed` or `cancelled` terminal event, or `waiting` for its pending wait; a reopened running run reports `not completed`. `--message` uses the current cycle's terminal message and otherwise keeps the existing no-final-message error. Single-cycle output, `--field`, `--json` and archived-run restore guidance are unchanged.
- 1d83795: CLI command-surface and error-path fixes from the whole-system sweep:
  
  - Expected operational failures (unknown run ids, unreadable or malformed run artifacts, missing `--json-file` inputs, and filesystem errors) now print a clean message and exit non-zero instead of escaping `main()` as a fatal stack trace; unexpected errors remain fatal with their cause chain preserved.
  - `trailstep help`, `trailstep --help`, and `trailstep -h` print the usage text and exit 0 instead of falling through to a workflow-id error.
  - `trailstep continue <run>` usage now matches its tested contract: it clears a pending cancellation marker and resumes only a waiting run, and points cancelled runs at `trailstep retry`.
  - Usage text now documents `output --message`, `runs --json`, `mcp`, and `skill-check`, and `RunCommandArgs` no longer carries a discarded `workflow` field.
  - `agents` commands treat config maps with own-property lookups and null-prototype working maps, so `Object.prototype` names are no longer reported as existing agents and `agents delete` refuses missing agents instead of reporting false success.
  - Relative local provider paths stored by `providers add` are anchored as absolute paths and local-package registrations resolve against the project root, so a registration added from one directory keeps working from another.
- 1d83795: CLI update, workflow-library, notices, and storage-test fixes from the whole-system sweep:
  
  - `trailstep update` re-reads each workflow package's `trailstep.recommendedConfig` after installing updates and drives the prompt/apply decision from the refreshed plan, so a newly published recommendation (including a package's first-ever recommendation) is applied instead of the pre-update version's plan.
  - Deprecation scan targets now include directly registered `path#export` workflow files, so `doctor` and `update` preflight scan them.
  - `trailstep update --workflow <unknown>` now fails non-zero naming the unknown workflow instead of reporting "No workflow package updates are available."
  - `trailstep storage status` and `gc` print archive-manifest corruption warnings to stderr instead of silently dropping unreadable manifests, and storage restore/pin/delete refusals now exit non-zero with a clean CLI message rather than a fatal stack trace.
  - `trailstep help` no longer shadows a registered workflow/agent named `help`, and `open` / provider lookups no longer treat `Object.prototype` members (for example `toString`) as configured config entries.
  - Storage command tests now cover gc dry-run/apply parity, restore overwrite refusal, pinned-run pin/unpin/delete safety, archived-vs-hot behavior, corrupt manifest warnings, and refusal exit codes.
- 57ae516: Automatic storage retention is fail-closed on the event trail. `planStorageLifecycle`, `applyStorageLifecycle` and direct `archiveRun` authorize a hot-run archive/delete only from a new `assessStorageEligibility` result: a complete strict read of `events.jsonl` containing a current-cycle `workflow.completed`/`workflow.failed`/`workflow.cancelled` event, no pin, and ownership that is strictly observed as absent (missing lock or an assessable dead pid). Track snapshots are no longer read or required: a terminal run whose `track.json` is missing, malformed or unreadable is eligible, which widens the destructive gate compared with the earlier track-required rule (`StorageEligibilityCode` drops `eventless-terminal-track`, `track-missing` and `track-unreadable`; `StorageTrackObservation` is retained for shape compatibility and is always `missing`). Eventless trails, parked failures, waits, cancellation requests, reopened cycles, malformed/partial/unreadable trails, pinned runs and malformed/unreadable/unassessable locks produce no automatic action; direct archive refuses them with a diagnostic. Explicit `deleteRun` remains an operator action for non-terminal runs but now also refuses live, malformed, unreadable or unassessable lock ownership. The new `observeRunLock` seam keeps missing, malformed, unreadable, live, dead and unknown ownership distinct without widening the tolerant read-only `isRunLockLive`. Eligibility is still revalidated at the action boundary only as far as D4 can; the archive/delete race is not solved and remains D5 work. `trailstep storage gc` may therefore retain more legacy or inconsistent runs, and its usage text now says so.
- 28e385b: Live-validation defect fixes across the run-state classifier, CLI/MCP surfaces and flows:
  
  - Blocked outcomes are now reported through summaries and the status contract row instead of being dropped.
  - Runs with large trails and a live lock are classified correctly, and root workflowId is recovered from the head of the trail.
  - Workflow input templates and `exampleInput` now emit required-only, schema-valid values.
  - Wait answer hints are schema-valid and shell-quoted safely.
  - Machine-mode provider runs capture stderr and mirror it to the human stream, while machine warnings stay quiet.
  - Unknown workflow refs matched by the hash grammar now return workflow suggestions and input-template recovery hints.
  - The orchestrator description ref now resolves against the published architecture set.
- 3d4d0da: `trailstep init` and pi MCP registration now reconcile a stale TrailStep-managed pi `mcp.json` entry in place when it uses a recognized TrailStep CLI layout (`.../@trailstep/cli/dist/index.js` or monorepo `.../engine/cli/dist/index.js`) or a bare `trailstep` shim (with no `TRAILSTEP_CLI_ENTRY` or one pointing at a recognized layout), or has outdated exposure/description/toolExposure. The write reports `updated` whenever the merged entry content changes (including command or env changes), skips rewriting semantically equal entries (ignoring formatting/key order), preserves non-managed pi fields and extra env vars, updates or removes the managed `TRAILSTEP_CLI_ENTRY`, and refuses genuinely foreign differently-configured entries or entries with malformed `env` under the same server name without modifying the file.
- dd5e6b3: Install and refresh packaged TrailStep skills only for detected supported coding agents instead of passing `--agent *`; when no supported agents are detected, skip spawning the skills CLI with a warning and leave skill installation markers unchanged.
- 712cdcb: Local workflow adds now resolve relative and absolute workflow paths against the invocation cwd at add time and store the absolute path in the registry `targetRef` (preserving any `#export` suffix). This applies to direct workflow files/directories and local directory bundle packages, including global-scope adds; npm/GitHub package specs remain package refs, and bindings recorded before this change with relative paths still resolve against the project or home registry base.
- 712cdcb: Workflow reference resolution now resolves package bundle refs such as `@scope/pkg#name` and legacy discovered package refs against the project root while direct relative file refs and local relative/absolute bundle paths continue to resolve against the invocation cwd. Registered package metadata keeps resolving from its package install root, and workflow suggestions consult the same project-root discovery. This lets `trailstep run`/`describe` from a nested directory resolve project-installed packages without changing local path behavior.
- 1b3d7d5: TrailStep skill installation and refresh now run the `skills` CLI in the resolved project root instead of inheriting the process cwd. Running `trailstep init` or `trailstep update` from a nested directory installs and refreshes project skills at the project root without creating a nested `.trailstep` tree, and the injectable skills process runner receives the explicit `{ cwd }` option.
- 1b3d7d5: Global-scope pi MCP registration now resolves its config path from the injected `homeDir` through the shared scope layout instead of the ambient home directory. `PI_CODING_AGENT_DIR` still takes precedence when set, and project/local scope continues to write `<projectRoot>/.pi/mcp.json`.
- 3623af8: TrailStep self-update planning now treats a missing project `package.json` as an empty plan instead of failing with ENOENT, so `trailstep update --project` on a package-less project exits 0 with the existing no-dependency message and runs no package commands, while `trailstep update --all` continues planning its other update scopes. Malformed or non-object project manifests still fail as errors, no manifest is ever created by planning, and each planned update carries its install root so dependency rewrites and installs run in the manifest root they were planned from.
- 3623af8: `trailstep update --all` now also plans and applies TrailStep package updates for official `@trailstep/*` dependencies listed in the global packages manifest (`<homeDir>/.trailstep/packages/package.json`), using the same peer-compatible self-update resolver as project updates. Dependency rewrites and package-manager installs run only in the global packages root, non-TrailStep global dependencies and the project `package.json` stay untouched, a missing global manifest is an empty plan that is never created, and planning output names the global provider install root. Bare `trailstep update` remains global CLI only, and `--project`, `--workflows`, and `--workflow` do not touch the global provider manifest.
- 5c53780: `trailstep watch` now confirms would-be-crashed observations by re-reading the run lock and then the event trail, so a run that appends its terminal event before releasing the lock (or acquires the lock for a resume/cancellation) is reported by its actual state instead of transiently as `crashed` / `no-live-process`.
- 0add27f: `track.json` and `branches/<id>.json` are no longer written or read: the event trail is the single source of run state. `RunSummary.track` and `trackWarning` remain and are rebuilt from the fold; the public names `TrackSummary`, `BranchSummary`, `TrackStateSignal` and `readTrackStateSignal` are removed. `@trailstep/cli`'s cancel acquires the run write path under the lock, and `runs`/`watch` read the trail fold instead of a track snapshot. `@trailstep/mcp`'s `trst_watch` folds the trail and lock and no longer reads `track.json`. A run directory created before this release still classifies from its trail; its `track.json` is left untouched on disk.
  
  Classifier and contract re-baseline: non-empty lockless trails now classify `stale` (no-live-process) instead of `unknown`; a live track snapshot no longer implies an active owner. The 30-row contract matrix re-baselines 15 rows (`started-only-no-track`, `running-track-live`, `waiting-track`, `cancelled-resumed`, `failed-retried`, `wait-earlier-cycle-resumed`, `dangling-step-no-track`, `bare-cancel-no-track`, `bare-cancel-waiting-track`, `bare-cancel-superseded`, `cancel-after-resume`, `eventless-live-track`, `running-track-live-dead-lock`, `eventless-terminal-track`, `bare-cancel-malformed-track`), each carrying a reason note. The evidence query projector revision advances 4 -> 5 because `execution.coverage` now derives from the bounded event scan plus run-lock observation instead of a track read.
  
  Public surface and behavior details: `ClassifyRunStateOptions` drops `trackSignal`, `maxTrackBytes` and `signal`; `readRunEventsSince().text` is now delta-only (the text read since the cursor, not the whole file) and its doc comment says so; `StorageEligibilityCode` drops `eventless-terminal-track`, `track-missing` and `track-unreadable`, and `StorageTrackObservation` is always `missing`; `listRunSummaries` accepts `limits: { maxRuns, deadlineMs }` and surfaces `trackWarning` when its bounded tail fold was truncated; `packages/mcp/README.md` no longer documents track-metadata crash behavior. The core public surface adds `listCurrentPendingWaits` so `trst_resume` and operator wait-answer/watch surfaces share the cycle-aware pending-wait view; single-continuation resumes now emit the resumed branch's terminal `branch.statusChanged` event (so resumed runs keep branch summaries and wait metadata is cleared on done branches), and scheduler branches forward `getRunState` so persisted attempt budgets are honored. Continue/retry of pre-P1b parallel runs with no `branch.created` events is refused with `legacy_parallel_run_unsupported` and an explicit recovery message instead of a replay step-id drift.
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
- 4a7db86: Continue and retry command refusals now report `Continue failed:` and `Retry failed:` instead of `Workflow failed:`. The machine error codes (for example `continue_failed`) and the fresh-run `Workflow failed:` message are unchanged.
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
- Updated dependencies [b68593f]
- Updated dependencies [ee0e38a]
- Updated dependencies [57ae516]
- Updated dependencies [28e385b]
- Updated dependencies [b68593f]
- Updated dependencies [2464169]
- Updated dependencies [49fb146]
- Updated dependencies [f3f4330]
- Updated dependencies [0add27f]
- Updated dependencies [63668c9]
- Updated dependencies [d96339a]
- Updated dependencies [287322e]
- Updated dependencies [b366669]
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
  - @trailstep/mcp@0.6.0

## 0.11.0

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
  - @trailstep/mcp@0.5.0

## 0.10.0

### Minor Changes

- 167b58e: Make global / project / local config scopes actually compose.
  
  - Config scopes now deep-merge with a single `mergeConfigScopes` implementation. Previously only `agents` was deep-merged, so a project `settings.timeout` deleted a global `settings.retry`, and a local `workflows.<id>.agents.<role>` deleted every other role for that workflow in the project and global scopes. Arrays still replace wholesale; `undefined` never overrides; `null` deliberately clears.
  - `trailstep agents <workflow>` now uses the same merge as the runtime. It previously used a third, deeper merge and would list roles the runtime would never see, which made configuration bugs very hard to diagnose. The output also gains a `Sources:` block naming which scope supplied each configured entry, and a new test asserts the display and `resolveAgentTargets` agree.
  - One malformed config file no longer breaks every command. A global or project config that cannot be read or parsed is reported through `configErrors` (and on stderr by `run`, `continue` and `retry`) instead of throwing, so the remaining scopes still apply.
  - The workflow registry is read through the same loader as the rest of the config, instead of a second, independently merged user-registry path. `workflowRegistry` is the canonical key; the legacy `workflows` string leaves that `trailstep add` still writes keep resolving for one release.
  - New project-root discovery (`resolveProjectRoot`): `TRAILSTEP_PROJECT_ROOT` if set, else the invocation directory when it already has a `.trailstep` directory, else the nearest ancestor with `.git`, else the nearest ancestor with `package.json`, else the invocation directory. `run`, `continue` and `retry` resolve config, the workflow registry and run artifacts at that root while agents keep running in the invocation directory. Running a workflow from a nested directory previously created a second `.trailstep/` tree there and silently ignored the project's config and runs root. **If you have stray `.trailstep/` directories in subdirectories, delete or move them.**
- 167b58e: Make config writes crash-safe and align scope defaults.
  
  - Scope config files are now written atomically through `atomicWriteJson`, and a new `updateRawTrailStepConfigFile` gives every read-modify-write caller one safe path. Two concurrent `trailstep add` / `trailstep agents set` invocations previously lost one update, and a crash mid-write left truncated JSON.
  - `appendGitignoreEntry` only treats `ENOENT` as "file is empty". Any other read failure (`EACCES`, `EISDIR`, `EBUSY`, `EPERM`) now throws instead of silently overwriting the user's entire `.gitignore` with a single entry. The append itself is atomic.
  - The duplicated agent/role writers in `add` and `agents` are collapsed into one implementation, so the two commands can no longer drift.
  - `trailstep agents rename` no longer half-applies: references are renamed before the config is rewritten, so a failure leaves the agent addressable under its old name.
  - **Behaviour change:** `trailstep add --yes` without `--scope` now registers in the **local** (gitignored) scope. It previously registered in `project`, which meant an automated or agent-driven invocation silently committed to the team's shared config while an interactive run did not. Pass `--scope project` to share.
  - `trailstep agents explain` no longer requires `--scope`, since it reports the merged effective config across all scopes.
  - The named-agent picker only offers reserved size names (`tiny`, `small`, `medium`, `large`, `xl`) that some scope actually configures, instead of leading users into "does not exist in any config scope".

### Patch Changes

- 167b58e: Add a per-run execution lock and make process death observable.
  
  - New `run.lock` artifact (`acquireRunLock` / `releaseRunLock` / `readRunLock` / `isRunLockLive`, exported from `@trailstep/core`) guarantees only one process drives a run directory. Liveness is decided by pid, so a lock left behind by a SIGKILL, OOM or power loss is broken automatically instead of bricking the run. The lock is released on every exit path including `waiting`, so a later `continue` can resume.
  - `runWorkflow` now fails with `run_already_active` instead of executing a second concurrent driver over the same `events.jsonl`, `state.json` and agent artifacts. This is what previously happened when an MCP client retried a `trst_resume` whose blocking continue had outlived the transport timeout.
  - `failWorkflow` and `cancelWorkflow` tolerate an event-append failure, so the real failure always reaches the caller instead of being replaced by a persistence error.
  - The CLI bin now attaches `unhandledRejection` / `uncaughtException` handlers and a `.catch()` on `main()`. Previously an unexpected rejection killed the process silently, leaving the event trail with no terminal event and every observer reporting "in progress" forever.
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
- Updated dependencies [167b58e]
  - @trailstep/core@0.9.0
  - @trailstep/mcp@0.4.0

## 0.9.2

### Patch Changes

- ca82696: Fix the global `trailstep` command silently doing nothing (exiting 0 with no output) when the bin shim is installed as a symlink; resolve the invoked script path before the CLI entry guard runs. Also resolves the CLI entry path used for spawned MCP server launches through symlinks.

## 0.9.1

### Patch Changes

- cf75cb1: Enable durable continue and retry for answered parallel-track waits.
  
  - `runWorkflow` continue on a run whose root start is a parallel track now resolves answered parallel branches via persisted branch answers (`findAnsweredParallelBranches`, now exported from `@trailstep/core`); with no answered branch yet it re-parks on the pending wait instead of failing, and with an answered branch it resumes that branch through branch-scoped replay.
  - Check waits are self-evaluating: a continue with no answered branch but a pending `check` wait resumes that branch so the check re-runs, while input waits park answer-less on the pending wait.
  - Branch-scoped wait resumes resolve the waiting step node out of the workflow start continuation tree (parallel nodes, continuation arrays, derived branch ids, invoked-workflow branches) and replay from that node (`ResumeWaitOptions.startNode`, `replayCompletedSteps({ startNode })`); the first answered branch replay is reused for the `workflow.resumed` emit instead of replaying twice, and a branch-scoped replay failure surfaces as resume validation instead of being silently skipped.
  - A branch parking into `waiting` no longer cancels its sibling branches on the same track (parallel-track and root-continuation-array schedulers), so multiple branches can hold durable waits concurrently.
  - `findLatestPendingWait` is branch-aware (`findLatestPendingWait(events, branchId)`); events without a branch belong to the implicit root branch.
  - `trailstep continue` (and `answer --continue`) gates on answered parallel branches first, mirroring the runtime: once a split-track branch has its answer artifact, continue resumes it instead of gating on the latest pending wait's missing answer.
  
  Also removes the deprecated `@trailstep/authoring` `defineWorkflowOriginal` re-export shim (the authoring package now re-exports `defineWorkflow` from `@trailstep/core` directly).
- 6ba4d32: Refresh the packaged TrailStep usage and authoring skills with the latest verified CLI, runtime, retry, execution, and MCP behavior, and replace dead OpenViking context-store doc links in the shipped npm READMEs with repository links.
  
  - The packaged `trailstep` usage skill now covers the run lifecycle (`continue`, `answer` with `--branch`/`--continue`, `retry`, `cancel` with `--clear`), automatic retries (`retry.maxAttempts` default 2, `retry.retryOn` default `"transient"`), execution settings (`settings.execution` global/per-workflow, field-by-field merge, `contextFiles` default `true`), and the current MCP server contracts (non-blocking `trst_run_workflow`, per-workflow tool exposure via `mcp.perWorkflowTools`, `trst_watch` runs-root handling, `trst_answer`/`trst_resume`).
  - The packaged authoring skill now documents retry configuration and the durable parallel fan-out/join (`parallel(...)` + `.post(...)`, aggregate `{ status, branches }`, `failurePolicy`), and keeps the workflow-authored `skill` guidance aligned with the hard-removed generated-skills feature.
  - Shipped npm READMEs no longer link to the canonical OpenViking context-store doc URIs (which are not resolvable from npm installs); they link to the corresponding repository files instead.
  
  No changes to workflow authoring APIs or persisted event schemas.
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
  - @trailstep/mcp@0.3.2

## 0.9.0

### Minor Changes

- 9fc5734: HARD-REMOVE the deprecated per-workflow generated-skills feature from the TrailStep CLI.
  
  Breaking changes:
  
  - `trailstep add` no longer accepts `--project-skill` or `--user-skill`; both flags are now rejected as unknown options.
  - Generated per-workflow skill files are no longer written during `trailstep add`.
  
  Migration:
  
  - Agents that should discover registered workflows use the TrailStep MCP server (`trst_*` tools) or the packaged TrailStep skills installed via `trailstep init --install-skill`.
  
  No changes for `trailstep init --install-skill`, `trailstep skill-check`, the packaged `trailstep-skill` / authoring-skill installs, or provider execution-time skill handling.

### Patch Changes

- Updated dependencies [9fc5734]
  - @trailstep/core@0.7.0
  - @trailstep/mcp@0.3.1

## 0.8.0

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
- 01690f3: Register the TrailStep MCP server with pi by writing pi's `mcp.json` entry directly instead of going through `add-mcp`.
  
  pi's `exposure` / `toolExposure` keys are pi-only concepts that `add-mcp` cannot express, so every pi user used to get the default whole-server `codemode` exposure. The direct write now applies an exposure profile that keeps the generic run-loop tools (`trst_run_workflow`, `trst_watch`, `trst_answer`, `trst_resume`) `direct` while the large-schema per-workflow `trst_*` tools stay `codemode`. The scope-to-path mapping is fixed as well: project and local scope write `<project>/.pi/mcp.json`, global scope writes `$PI_CODING_AGENT_DIR` (or `~/.pi/agent`) `mcp.json`, and pi is excluded from the `add-mcp` agent list so no competing user-level entry is written. The write is atomic, preserves other servers and unknown top-level keys, never clobbers a differently-configured entry, and never fails the run: it warns and prints the manual `pi mcp add <name> -- <command> <args...>` command instead. Every other coding agent keeps the existing `add-mcp` path.
- 51d35f5: Share the remaining duplicated helpers.
  
  `@trailstep/authoring`: exports the canonical `nonEmptyOptional` and
  `nonEmptyOrDefault` string helpers (`packages/authoring/src/strings.ts`) so that
  workflow packages share one "trim, then drop empty" definition.
  
  `@trailstep/cli`: the six per-command `parseFlags` copies (`add`, `agents`,
  `init`, `mcp`, `providers`, `remove`) now share one shape-driven parser
  (`packages/cli/src/internals/command-framework/flags.ts`). Each command keeps
  parsing exactly what it parsed before — same accepted flags, same error
  messages, same empty-value and missing-value handling — and the shared
  `agent_targets_unavailable` guard now lives in one place
  (`packages/cli/src/internals/agent-config/agent-targets-error.ts`) used by both
  the `add` and `agents` commands.
  
  `@trailstep/create-flows`, `@trailstep/sub-agents`: the duplicated
  `nonEmptyOptional` helper is imported from `@trailstep/authoring`, and the
  worktree input subschema is declared once
  (`delegateWorktreeInputShape` in `packages/sub-agents/src/delegate/schema.ts`)
  and reused by the delegate and delegate-parallel input shapes.
  
  This is a behavior-preserving refactor: no public workflow shape, CLI flag
  behavior, or runtime behavior changed.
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
- 3d3dc86: Verticalize the CLI internals and the create-flows shared directory.
  
  `@trailstep/cli`: the loose `packages/cli/src/internals/` root files that formed
  one concern now live in `packages/cli/src/internals/command-framework/`
  (`command.types.ts`, `command.types.test.ts`, `command-registry.ts`,
  `command-registry.test.ts`), and `official-provider-specs.ts` was folded into
  `packages/cli/src/internals/providers/official-providers.ts` alongside the
  existing official-provider package helpers. Every importer was updated.
  
  `@trailstep/create-flows`: the misnamed `src/feature-implementation/shared/`
  directory was split. The cross-flow contracts imported by the sibling
  `grill-it-away` and `take-it-away` flows (`agent-roles.ts`, `input-schema.ts`,
  `output-schema.ts`, `constants.ts`) moved to package level at
  `packages/create-flows/src/shared/`. The feature-implementation-only files
  (`story-state.ts`, `story-view.ts`, `review-schema.ts`) stayed inside
  `packages/create-flows/src/feature-implementation/shared/story/`, and the prompt
  fragment markdown files moved to
  `packages/create-flows/src/feature-implementation/prompts/`.
  
  This is a behavior-preserving refactor: no public export, workflow shape, or
  runtime behavior changed.
- Updated dependencies [3d3dc86]
- Updated dependencies [51d35f5]
- Updated dependencies [28e6560]
- Updated dependencies [94788f4]
- Updated dependencies [3d3dc86]
- Updated dependencies [94788f4]
- Updated dependencies [51d35f5]
- Updated dependencies [337eab6]
- Updated dependencies [65f6a96]
- Updated dependencies [94788f4]
- Updated dependencies [51d35f5]
- Updated dependencies [51d35f5]
- Updated dependencies [81a4942]
  - @trailstep/core@0.6.0
  - @trailstep/mcp@0.3.0

## 0.7.0

### Minor Changes

- 1d20c85: Extend `trailstep update --project` / `--all` self-update scope to include `@trailstep/mcp` and provider packages (`@trailstep/provider-claude`, `@trailstep/provider-codex`, `@trailstep/provider-gemini`, `@trailstep/provider-pi`) when present in `package.json`. Peer-compatible resolution against latest stable `@trailstep/core` matches the existing authoring/cli pattern; packages without a core peer fall back to latest stable. Absent packages are ignored, and authoring/cli compatibility is now only required when installed.

### Patch Changes

- 805dbe9: Add opt-in lean `execution` context (`AgentExecutionConfig`, `resolveAgentExecutionConfig`, `DEFAULT_AGENT_EXECUTION`) on agent steps and workflow roles, rendered through provider `hygiene` capability mappings into `{{tools}}`, `{{skills}}`, `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` argv templates. Wire hygiene placeholders into all four provider manifests (pi, claude, codex, gemini), default every delegate workflow to the lean context, and document flag splitting plus the `project-only` collapse on CLIs without a dedicated project-only flag.
- 69db9a9: Retry transient working-agent spawn failures with exponential backoff instead of burning the agent target chain. Windows process-level deaths (e.g. `0xC0000142` `STATUS_DLL_INIT_FAILED`) and resource-exhausted spawn errors are now classified as transient: the format phase is retried in the same session (never re-running Phase 1 work) and failing targets are retried before falling back, with growing jittered delays (default 4 attempts, 2s base, x3, 60s cap) configurable via `settings.spawnRetry`. Failures are now visible the moment they happen: new `agent.attemptFailed` events, an incremental `attempts.json` audit trail per step, and captured spawn `stderr.txt` artifacts. Track state records `ownerPid` so runs left `running` by a dead runner are reported as orphaned instead of silently active.
- Updated dependencies [805dbe9]
- Updated dependencies [69db9a9]
  - @trailstep/core@0.5.0
  - @trailstep/mcp@0.2.2

## 0.6.0

### Minor Changes

- d34b528: Split MCP server registration per scope: project/local registrations keep the `trailstep` server name with a pinned `mcp --project <absolute dir>` command, while global registrations now use the distinct `trailstep-global` server name and omit `--project` so the server follows the agent client's current project (layered project tools plus global `~/.trailstep` tools). Global manual and spawn argv now include `--global` and reflect the omitted `--project`, and the manual fallback command is rendered with the resolved scope's flags and server name when add-mcp cannot be resolved.
- a42b8b9: Lock `add-mcp` MCP registration to the resolved workflow scope and make the manual fallback robust. `trailstep init` and `trailstep add` now pass their resolved `--scope local|project|global` through to `offerMcpRegistration({ scope })`, so registration uses the same scope with no second WHERE prompt. Every manual fallback (`add-mcp` unresolvable, spawn failure, `ERR_TTY_INIT_FAILED`, or a declined local registration) now re-renders the printed `npx add-mcp` command with the resolved scope flags (`--gitignore` / `--global`) and the resolved server args. Headless `--yes` behavior is unchanged: no prompts, print the manual command, never spawn. `add-mcp` is promoted from a devDependency of `@trailstep/mcp` to a production dependency so published installs of `@trailstep/cli` can resolve the `add-mcp` bin entry (packaging trade-off: every `@trailstep/mcp` install now pulls in `add-mcp`; resolution walks cli -> `@trailstep/mcp` package root -> `add-mcp` and works even before `@trailstep/mcp`'s dist is built).

### Patch Changes

- Updated dependencies [a42b8b9]
  - @trailstep/mcp@0.2.1

## 0.5.0

### Minor Changes

- 30edf9e: Per-workflow MCP tools with automatic generation and registration. Adding a workflow now generates `.trailstep/mcp/trst_<id>.json` (description plus input params from `defineWorkflow` input shape), refreshed on `trailstep update --workflows`; the MCP server publishes each workflow as its own tool by default, with `mcp.perWorkflowTools: false` falling back to a `trst_list` catalog alongside the generic `trst_run_workflow` / `trst_watch` / `trst_answer` / `trst_resume` toolkit. `trailstep init` and `trailstep add` auto-offer `add-mcp` registration of the `trailstep mcp` server (absolute `--project`, headless-safe manual fallback). The legacy `skill` field in `defineWorkflow` remains accepted for backwards compatibility.
- eaa12bf: Added registration scope selection (project/local/global) to the MCP add-mcp offer. Interactive registration now asks where the MCP server entry should live after the register confirm: project (committed, default), local (project file appended to .gitignore with a preview before confirming), or global (user-level config, with a note that the entry still serves only the pinned project). Headless runs default to project scope and print the manual fallback without prompting. Scope flags are included in the rendered manual `npx add-mcp` command.
- 4dba420: Robust MCP server as thin adapters over existing run/watch/answer/continue seams. The MCP package now runs a real Model Context Protocol server (low-level Server plus StdioServerTransport): `trst_run_workflow` returns real run ids immediately while the run continues detached in the background, `trst_watch` streams `events.jsonl` offsets with long-poll, `trst_answer` writes real wait files with branch disambiguation, and `trst_resume` continues runs; `trailstep://project` and `trailstep://instructions` resources included. `trailstep mcp --project <dir>` is the foreground server (no detached spawn, no stubs). Core `load-order` uses `os.homedir` with explicit project dir and local-over-project-over-global precedence, and the manifest working-provider timeout guard no longer throws when no timeout is set.

### Patch Changes

- Updated dependencies [30edf9e]
- Updated dependencies [4dba420]
  - @trailstep/mcp@0.2.0
  - @trailstep/core@0.4.0

## 0.4.2

### Patch Changes

- f385f00: Add `--version` flag to the `trailstep` CLI. Prints the CLI package version and exits 0.
- cfc9af6: Fix silent exit when CLI binary is invoked through symlinks or hard links (e.g., workspace-linked global install). The `import.meta.url` vs `process.argv[1]` path comparison failed for linked paths, so `main()` was never called. Compare filenames (`index.js`) instead of full paths.

## 0.4.1

### Patch Changes

- 40871ed: Branch-scoped parallel wait-continue (Gaps 3+4) with branch-keyed parallel waits (Gaps 1+2).
  
  Gaps 1+2 (c0d78f5): decorateBranchEvent decorates wait.started/satisfied/failed with branchId+stepIndex on split tracks; waitEventKey/findPendingWaitsById/waitEventBranchId branch-aware with root fallback; trailstep answer accepts --branch and errors on ambiguous bare answers.
  
  Gaps 3+4 (594ac0b): replayToWaitingStep extended with optional branch scope {branchId, stepIndex} and readBranchRunState hydration; run-workflow.ts isWaitContinue replaces blanket guard with routing — resumes every waiting branch having recorded answer.json through root-continuation-array-scheduler restore (mirror retry path ~L971, never rebuild); unanswered branches stay waiting; done/failed/cancelled siblings never re-execute; CLI command.types.ts usageText documents --branch.
  
  Verification: core 389 tests pass; new co-located tests added; full E2E verified (delegate v4); regression verified clean (non-parallel paths unchanged); build green.
- 8e8bbe8: Fix Windows npm-shim spawning and bare `trailstep add` specs: working/custom/interactive provider commands and Pi model discovery now resolve `.cmd` shims to their Node entrypoint under `shell: false` (no-op on other platforms); bare npm specs like `@trailstep/create-flows` default to `@latest`, reusing the installed bundle when already present.
- Updated dependencies [40871ed]
- Updated dependencies [40871ed]
- Updated dependencies [8e8bbe8]
  - @trailstep/core@0.3.0

## 0.4.0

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
- 9c9e7e0: Split recommended-config consent out of the blanket `trailstep update` confirmation: when recommended config additions ride along with package/skill changes, a second prompt asks whether to apply them, and declining skips only the recommended config writes while the rest of the update proceeds.
- 5f40583: `trailstep update` now picks up skills for new workflow exports of already-installed workflow packages: workflow exports without registry entries ("untracked workflows") get generated skills written to `.trailstep/skills/`, run via their package bundle ref, and distributed after workflow package installs. Untracked workflow skills are distributed only to the skill target(s) the user chose at `trailstep add` time (persisted per registration in workflow metadata). For legacy registrations without a recorded choice, update infers the targets from where that package's skills already exist (project vs. user skill directory) and otherwise defaults to project-only, reporting what was chosen.

### Patch Changes

- 71f0ffe: Fix `trailstep add` silently skipping `trailstep.recommendedConfig` for local directory package sources (such as `./packages/sub-agents`); agent pools and workflow role mappings are now applied additively, matching npm-backed adds.
- Updated dependencies [4465267]
- Updated dependencies [7c4875c]
- Updated dependencies [aecaf30]
- Updated dependencies [432547d]
- Updated dependencies [f6013f5]
- Updated dependencies [796d814]
- Updated dependencies [763827d]
- Updated dependencies [71f0ffe]
- Updated dependencies [05fcb88]
- Updated dependencies [db93d74]
- Updated dependencies [64ba8ae]
  - @trailstep/core@0.2.0

## 0.3.2

### Patch Changes

- f11b394: Improve README guidance for interactive setup and clearer workflow authoring examples.

## 0.3.1

### Patch Changes

- ba31526: Improve public README documentation, getting-started guidance, and npm package positioning.
- Updated dependencies [ba31526]
  - @trailstep/core@0.1.1

## 0.3.0

### Minor Changes

- 8b8bef8: Fix `trailstep update` so it updates the globally installed CLI by default and refreshes the bundled TrailStep skill.

## 0.2.0

### Minor Changes

- f8527c7: Update both the init, agents and add flows to be way easier to use.
