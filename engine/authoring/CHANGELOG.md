# @trailstep/authoring

## 0.5.0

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
- 41d265a: Publish the accepted architecture charter into the target project, and add the core handle it needs.
  
  `@trailstep/core` gains `projectDirectory()` (re-exported by `@trailstep/authoring`): the absolute path of the project a run targets, resolved as `projectCwd ?? cwd ?? process.cwd()`, the same order run initialization uses. Workflows previously had no supported way to name the project root, so anything that had to write into the project had to guess it from an artifact path, which is wrong whenever `runsRoot` lives outside the project.
  
  `architectureCharter` now publishes on acceptance. After the human checkpoint accepts, a new deterministic `publish-accepted-artifacts` step copies the accepted set into `<project>/architecture/`: a generated `README.md` index with provenance and a generated-file marker, `charter.md`, `open-questions.md`, and `decisions/ARCH-00N.md`. The copies are byte-identical to the accepted run artifacts, so later agents and workflows can read the accepted architecture without the run directory, which is prunable runtime state. Agents stay read-only and nothing writes to the project before acceptance.
  
  Publishing is idempotent and guarded: a directory whose README carries the marker is replaced (`overwritten`), a directory the workflow did not generate is refused with `architecture_charter_publish_conflict` before anything is written, and no timestamps are emitted so an unchanged acceptance republishes identical bytes. The accepted output gains an additive, optional `architecture` field reporting the published paths plus the created/overwritten sets; outcomes recorded before this change remain valid. The checkpoint message now states that accepting writes `architecture/`, and the workflow, README, agent prompts and documentation no longer claim the target project is never written.

### Patch Changes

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

## 0.4.4

### Patch Changes

- Updated dependencies [5f379ec]
- Updated dependencies [267b15c]
- Updated dependencies [d26a2f9]
- Updated dependencies [8606842]
  - @trailstep/core@0.10.0

## 0.4.3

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

## 0.4.2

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
- Updated dependencies [cf75cb1]
- Updated dependencies [cf75cb1]
  - @trailstep/core@0.8.0

## 0.4.1

### Patch Changes

- 9fc5734: HARD-REMOVE the deprecated per-workflow generated-skills feature from the TrailStep CLI.
  
  Breaking changes:
  
  - `trailstep add` no longer accepts `--project-skill` or `--user-skill`; both flags are now rejected as unknown options.
  - Generated per-workflow skill files are no longer written during `trailstep add`.
  
  Migration:
  
  - Agents that should discover registered workflows use the TrailStep MCP server (`trst_*` tools) or the packaged TrailStep skills installed via `trailstep init --install-skill`.
  
  No changes for `trailstep init --install-skill`, `trailstep skill-check`, the packaged `trailstep-skill` / authoring-skill installs, or provider execution-time skill handling.
- Updated dependencies [9fc5734]
  - @trailstep/core@0.7.0

## 0.4.0

### Minor Changes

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

### Patch Changes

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

## 0.3.0

### Minor Changes

- 805dbe9: Add opt-in lean `execution` context (`AgentExecutionConfig`, `resolveAgentExecutionConfig`, `DEFAULT_AGENT_EXECUTION`) on agent steps and workflow roles, rendered through provider `hygiene` capability mappings into `{{tools}}`, `{{skills}}`, `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` argv templates. Wire hygiene placeholders into all four provider manifests (pi, claude, codex, gemini), default every delegate workflow to the lean context, and document flag splitting plus the `project-only` collapse on CLIs without a dedicated project-only flag.

### Patch Changes

- 69db9a9: Retry transient working-agent spawn failures with exponential backoff instead of burning the agent target chain. Windows process-level deaths (e.g. `0xC0000142` `STATUS_DLL_INIT_FAILED`) and resource-exhausted spawn errors are now classified as transient: the format phase is retried in the same session (never re-running Phase 1 work) and failing targets are retried before falling back, with growing jittered delays (default 4 attempts, 2s base, x3, 60s cap) configurable via `settings.spawnRetry`. Failures are now visible the moment they happen: new `agent.attemptFailed` events, an incremental `attempts.json` audit trail per step, and captured spawn `stderr.txt` artifacts. Track state records `ownerPid` so runs left `running` by a dead runner are reported as orphaned instead of silently active.
- Updated dependencies [805dbe9]
- Updated dependencies [69db9a9]
  - @trailstep/core@0.5.0

## 0.2.2

### Patch Changes

- Updated dependencies [30edf9e]
- Updated dependencies [4dba420]
  - @trailstep/core@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [40871ed]
- Updated dependencies [40871ed]
- Updated dependencies [8e8bbe8]
  - @trailstep/core@0.3.0

## 0.2.0

### Minor Changes

- 4465267: Add callback/check `.wait(...)` phases with `wait.done(...)` and `wait.pending(...)` helpers, durable pending metadata, and continue-time polling.
- 432547d: Add ambient immutable workflow input helpers, CLI input flags/setters, input templates, and final output printing.
- f6013f5: Add ordered durable `.wait(...)` phases for manual input pauses, including wait artifacts, wait events, waiting workflow results, and CLI answer guidance.
- 796d814: Add the imperative `notify` authoring API with durable progress, warning, and artifact events rendered by the CLI.
- 763827d: Add ordered `.display(...)` runtime phases that emit durable `step.display` events and render in the CLI terminal logger.
- 71f0ffe: Add the parallel-track runtime: track-scoped `globalState` with atomic branch storage, branch lifecycle and cleanup, track retry filters, and post continuations backing parallel delegate fan-out.
- 64ba8ae: Add project/execution cwd separation for workflow runs and step-level cwd overrides.

### Patch Changes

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

## 0.1.2

### Patch Changes

- f11b394: Improve README guidance for interactive setup and clearer workflow authoring examples.

## 0.1.1

### Patch Changes

- ba31526: Improve public README documentation, getting-started guidance, and npm package positioning.
- Updated dependencies [ba31526]
  - @trailstep/core@0.1.1
