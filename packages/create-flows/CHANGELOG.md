# @trailstep/create-flows

## 0.4.0

### Minor Changes

- c63c7ca: Add the reusable `architectureCharter` workflow (registered id `architecture-charter`). It interactively discovers product direction with the `architect` role, drafts a compact, evidence-linked charter proposal, renders it, and sends it to an independent `architectureReviewer` role before a single consolidated human checkpoint. Review findings carry `blocking` or `advisory` severity: advisory findings are surfaced but never block, an earlier blocking finding that the reviewer records as not-addressed or regressed cannot pass unless it is re-raised as blocking (a missing entry or a false `addressed` status is not independently detected), and an exhausted three-draft cycle parks the proposal at the human checkpoint instead of failing. Product questions that genuinely need the user are batched into at most two interactive discovery follow-ups. Acceptance, revision, and abort are durable checkpoint answers, and acceptance renders a separate accepted artifact set with charter, open-question, decision, discovery, and transcript paths plus discovery/review/human-revision counters. The workflow writes only run artifacts and never mutates project source, canonical documentation, or Git state. The package ships no agent presets: installing or updating it does not modify agents or workflow role mappings in your TrailStep config, and `architect`/`architectureReviewer` resolve from the configuration you provide.
- 29d20ed: Implementation flows now resolve a project's accepted architecture rulings and inject the
  sections each step declares into that step's prompt.
  
  A project's rulings are read from `<project>/architecture/` once per run, before the first
  agent step, and held in run state. The `create-or-improve-implementation-strategy` step
  renders `charter#critical-product-guarantees` and `charter#named-replaceable-boundaries`,
  so the planner argues from the project's own guarantees and replaceable boundaries instead
  of generic conventions. Rulings are injected as content, never as a path the agent is told
  to read, and prompt builders stay pure and take the resolved content as input.
  
  Rulings are resolved once and never re-resolved on resume: a resumed run keeps the rulings
  it started with, so a charter edited mid-run cannot silently re-plan later steps, and a ref
  that stopped resolving cannot turn a resume into a spurious step-drift failure.
  
  Behaviour change: `architecture/` is now required for these flows. A project without it
  fails before any agent runs with `architecture_context_missing` and a message naming the
  architecture-charter workflow (the future `init`). There is no silent fallback to an
  unguided prompt. Further failures are typed too: `architecture_context_ref_unknown`,
  `architecture_context_ref_ambiguous`, `architecture_context_incomplete` and
  `architecture_context_state_missing`.
  
  This slice introduced the declaring-step map, the resolver and the loader; every other
  implementation step that should argue from a ruling is wired in a follow-up patch changeset.
- 41d265a: Publish the accepted architecture charter into the target project, and add the core handle it needs.
  
  `@trailstep/core` gains `projectDirectory()` (re-exported by `@trailstep/authoring`): the absolute path of the project a run targets, resolved as `projectCwd ?? cwd ?? process.cwd()`, the same order run initialization uses. Workflows previously had no supported way to name the project root, so anything that had to write into the project had to guess it from an artifact path, which is wrong whenever `runsRoot` lives outside the project.
  
  `architectureCharter` now publishes on acceptance. After the human checkpoint accepts, a new deterministic `publish-accepted-artifacts` step copies the accepted set into `<project>/architecture/`: a generated `README.md` index with provenance and a generated-file marker, `charter.md`, `open-questions.md`, and `decisions/ARCH-00N.md`. The copies are byte-identical to the accepted run artifacts, so later agents and workflows can read the accepted architecture without the run directory, which is prunable runtime state. Agents stay read-only and nothing writes to the project before acceptance.
  
  Publishing is idempotent and guarded: a directory whose README carries the marker is replaced (`overwritten`), a directory the workflow did not generate is refused with `architecture_charter_publish_conflict` before anything is written, and no timestamps are emitted so an unchanged acceptance republishes identical bytes. The accepted output gains an additive, optional `architecture` field reporting the published paths plus the created/overwritten sets; outcomes recorded before this change remain valid. The checkpoint message now states that accepting writes `architecture/`, and the workflow, README, agent prompts and documentation no longer claim the target project is never written.

### Patch Changes

- 8a78bf1: The remaining feature-implementation steps now declare and render architecture rulings.
  
  `create-feature-doc`, `review-implementation-strategy`, `slice-implementation-stories`,
  `write-red-tests` and `review-story-implementation` each declare their own refs in
  `FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP` and render only those, so the feature
  writer, planning reviewer, slicer, red-test writer and story reviewer argue from the
  project's own rulings instead of generic conventions.
  `review-implementation-strategy` renders the same two rulings the planner cited and names
  them in its review criteria, so the reviewer can check the plan against the guarantees and
  boundaries it claims to respect.
  
  Every step that renders a ruling receives the resolved context through its step input on
  every path that reaches it: initial entry through `load-architecture-context`, a human
  revise at `planning-checkpoint`, the failed-review retry, and each story-loop re-entry.
  Steps that need no ruling (`implement-green`, `validate-story`, `story-doctor`,
  `story-router`, `commit-reviewed-story`, `open-pull-request`) keep an empty entry in the map
  so the omission is a recorded decision. Fail-closed behaviour is unchanged: a run whose
  persisted context does not cover a step's declared refs still fails with a typed
  `architecture_context_incomplete` instead of rendering a prompt without the ruling.
- 41d265a: Treat provider rate limits as transient and keep research siblings when one branch fails.
  
  `@trailstep/core`: a provider CLI can exit `0` and still answer with a rate limit (pi writes a JSONL transcript whose final message has `stopReason: "error"` and a `429 … rate_limit_error`; Claude writes `is_error: true`). That answer used to be parsed as step output, so a transient limit surfaced as "failed output validation after 3 format attempts" and then `agent_target_exhausted`, burning every target. Working-agent output is now scanned narrowly for a provider error marker plus a rate-limit token, and a match is reported as `agent_provider_failed` with `details.rateLimited` and a message that names the limit. The format phase retries the same session with the existing bounded `spawnRetry` backoff without consuming a validation attempt or rewriting the repair prompt; a rate-limited work phase is retried on the same target with backoff; a persistent limit fails with a clear message and `agent_target_exhausted` now includes the last failure's code and message. `agent.attemptFailed` payloads and `attempts.json` records carry `rateLimited` for auditability.
  
  Parallel nodes returned from a step now keep their `options`: previously `failurePolicy: "all-settled"` (and any concurrency hint) returned from a step's `.do()` was silently dropped, so the join failed fast.
  
  `@trailstep/create-flows`: `architectureCharter` fans out one research branch per blocking evidence-answerable question with `failurePolicy: "all-settled"` (no fixed concurrency cap), so one failing or rate-limited branch no longer discards successful siblings or stops the run before `compile-research`. Compile keeps the resolved sibling answers and turns a blocking evidence question whose branch failed into a human confirmation question, carrying the branch's failure reason; the run therefore routes to discovery instead of skipping past an unanswered blocker. Unanswered non-blocking evidence questions stay open as before.
- 395e170: Remove the two unwired story step factories.
  
  `explore-story` and `implement-story`, their prompts and their architecture-ref and
  mechanical-rule entries are deleted. No public workflow, workflow input shape or exported API
  changes: neither step was exported or reachable from the live `take-it-away` pipeline, the
  shared prompt-contract test moved to `shared/story/`, and the persisted
  `failed-exploration` route reason stays in the replay vocabulary. The `explore-story` value is
  also no longer recognized in implementation-doc `phases:` context metadata, so a block scoped
  only to that removed phase no longer applies; `phases: all` and the remaining live phase names
  behave as before.
- Updated dependencies [41d265a]
  - @trailstep/authoring@0.5.0

## 0.3.11

### Patch Changes

- @trailstep/authoring@0.4.4

## 0.3.10

### Patch Changes

- 167b58e: Refresh grill-it-away and take-it-away workflow contracts in their published descriptions.
  
  - The `grill-it-away` workflow description now states that grilling is interactive and waits for the user between follow-up questions: watch the run with `trst_watch`, answer the pending wait with `trst_answer`, and continue with `trst_resume` while the user responds; once confident, it hands off the full raw conversation transcript to feature implementation.
  
  - The `take-it-away` workflow description now documents that `conversation` is required and must be the full raw transcript of the conversation or feature request (not a summary), that `autoCommit` defaults to true, that `pullRequest` defaults to enabled (base `main`, remote `origin`, draft false) with optional title/body, and that `planningCheckpoint` defaults to disabled.
  
  No changes to workflow authoring APIs or persisted event schemas.
- @trailstep/authoring@0.4.3

## 0.3.9

### Patch Changes

- Updated dependencies [cf75cb1]
- Updated dependencies [6ba4d32]
  - @trailstep/authoring@0.4.2

## 0.3.8

### Patch Changes

- 9fc5734: HARD-REMOVE the deprecated per-workflow generated-skills feature from the TrailStep CLI.
  
  Breaking changes:
  
  - `trailstep add` no longer accepts `--project-skill` or `--user-skill`; both flags are now rejected as unknown options.
  - Generated per-workflow skill files are no longer written during `trailstep add`.
  
  Migration:
  
  - Agents that should discover registered workflows use the TrailStep MCP server (`trst_*` tools) or the packaged TrailStep skills installed via `trailstep init --install-skill`.
  
  No changes for `trailstep init --install-skill`, `trailstep skill-check`, the packaged `trailstep-skill` / authoring-skill installs, or provider execution-time skill handling.
- Updated dependencies [9fc5734]
  - @trailstep/authoring@0.4.1

## 0.3.7

### Patch Changes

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
- Updated dependencies [51d35f5]
  - @trailstep/authoring@0.4.0

## 0.3.6

### Patch Changes

- daa90b9: Fix `take-it-away` workflow tests that omitted `cwd` on retry `runWorkflow` calls, which made the story auto-commit step run `git add -A` and commit against the ambient repository instead of the test's temporary repo. The retry tests are now scoped to their temp working directory.
- Updated dependencies [805dbe9]
- Updated dependencies [69db9a9]
  - @trailstep/authoring@0.3.0

## 0.3.5

### Patch Changes

- 2dd0469: Remove the graphify availability hint from deterministic context preflight. Structural search hints now use focused `rg` suggestions only.
- @trailstep/authoring@0.2.2

## 0.3.4

### Patch Changes

- @trailstep/authoring@0.2.1

## 0.3.3

### Patch Changes

- 402144e: Refine feature-doc distillation prompts to preserve requested scope, uncertainty, non-goals, conversation context, and optional future ideas separately.
- Updated dependencies [4465267]
- Updated dependencies [432547d]
- Updated dependencies [f6013f5]
- Updated dependencies [796d814]
- Updated dependencies [763827d]
- Updated dependencies [71f0ffe]
- Updated dependencies [64ba8ae]
  - @trailstep/authoring@0.2.0

## 0.3.2

### Patch Changes

- f11b394: Improve README guidance for interactive setup and clearer workflow authoring examples.
- Updated dependencies [f11b394]
  - @trailstep/authoring@0.1.2

## 0.3.1

### Patch Changes

- ba31526: Improve public README documentation, getting-started guidance, and npm package positioning.
- Updated dependencies [ba31526]
  - @trailstep/authoring@0.1.1

## 0.3.0

### Minor Changes

- f110478: Made a minor change to the new feature prompt so that it's project agnostic

## 0.2.0

### Minor Changes

- 208deed: Updated the packages to actually work properly

### Patch Changes

- 40fcc52: Inline markdown prompt fragments into the bundled workflow entrypoint so installed npm packages do not require copied shared assets at runtime.
