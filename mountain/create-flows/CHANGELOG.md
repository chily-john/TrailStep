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
- 40c1aa5: Declare the package's workflow routing and prove it mechanically.
  
  `workflows` is a new public manifest listing, per registered workflow, the ordered step ids a run
  visits. `architectureCharter` declares one route per scenario (`greenfield`,
  `brownfield-evidence-only`, `brownfield-research`, `discovery-follow-up`); `takeItAway` declares
  `completed`, `planning-checkpoint`, `strategy-review-retry` and `validation-doctor`; `grillItAway` is a
  flat route because it only adds the grilling step before the shared feature-implementation route.
  Revisits (a reviewer revision, a second story, a failed story review) repeat ids that are already
  declared.
  
  A new `workflow-routing.test.ts` keeps the declaration honest without changing any workflow: it
  inventories every `step({ id: "..." })` literal under `src/` with the TypeScript AST (resolving a
  const-string id, failing loudly on a computed one) and requires it to match the declared id set
  exactly, requires the manifest keys to equal `package.json#trailstep.workflows` with each registration
  resolving to a defined workflow, and runs a stubbed in-process greenfield `architectureCharter` dry run
  whose visited `step.started` ids must equal the declared route.
  
  The one production change is `createDiscoveryStep`, which now declares its two step ids literally
  (`discover`, `discover-follow-up`) instead of computing `step({ id: options.id })`, so the inventory can
  read them. Behaviour is unchanged: both branches share the same implementation.
- 41d265a: Publish the accepted architecture charter into the target project, and add the core handle it needs.
  
  `@trailstep/core` gains `projectDirectory()` (re-exported by `@trailstep/authoring`): the absolute path of the project a run targets, resolved as `projectCwd ?? cwd ?? process.cwd()`, the same order run initialization uses. Workflows previously had no supported way to name the project root, so anything that had to write into the project had to guess it from an artifact path, which is wrong whenever `runsRoot` lives outside the project.
  
  `architectureCharter` now publishes on acceptance. After the human checkpoint accepts, a new deterministic `publish-accepted-artifacts` step copies the accepted set into `<project>/architecture/`: a generated `README.md` index with provenance and a generated-file marker, `charter.md`, `open-questions.md`, and `decisions/ARCH-00N.md`. The copies are byte-identical to the accepted run artifacts, so later agents and workflows can read the accepted architecture without the run directory, which is prunable runtime state. Agents stay read-only and nothing writes to the project before acceptance.
  
  Publishing is idempotent and guarded: a directory whose README carries the marker is replaced (`overwritten`), a directory the workflow did not generate is refused with `architecture_charter_publish_conflict` before anything is written, and no timestamps are emitted so an unchanged acceptance republishes identical bytes. The accepted output gains an additive, optional `architecture` field reporting the published paths plus the created/overwritten sets; outcomes recorded before this change remain valid. The checkpoint message now states that accepting writes `architecture/`, and the workflow, README, agent prompts and documentation no longer claim the target project is never written.

### Patch Changes

- d2a04e3: Make the `architecture-charter` workflow replay-safe and its published directory reconcile stale files.
  
  A resumed brownfield run now reuses the inventory and coverage artifact recorded by the live inventory attempt instead of re-scanning the live project, so a project that changed while the run waited at the checkpoint cannot corrupt the run's evidence or cause a step-drift failure. A fresh run still inventories the project it starts against.
  
  A pre-upgrade parked brownfield run without a persisted inventory artifact now falls back to a one-time live scan so it stays resumable, while a persisted artifact that belongs to another attempt still fails closed with explicit restart guidance.
  
  Publishing an accepted architecture into `architecture/` now removes files recorded by the previous publication that the new accepted set no longer emits (for example a retired decision or a dropped coverage matrix), while leaving foreign unlisted files and directories without the publication marker untouched. The generated README records the published file manifest that makes this reconciliation exact.
- d2a04e3: Refresh the generated architecture-rules prompt guidance so it names the blocking `pnpm arch:check --check` arm as the `pnpm verify` gate, matching the root verify script. The generated architecture skill's state contract now also states that `pnpm verify` composes the blocking `--check` arm and `pnpm verify:quick` composes the blocking `--changed` scope.
- d2a04e3: Fix five `feature-implementation` story-loop defects:
  
  - Blocked story routes are now recoverable: retrying a failed blocked route re-enters the blocked phase as a fresh step occurrence instead of replaying the terminal `blocked` failure, resumes `implement-green` with the recorded failed-validation/review evidence, and successful re-entry clears the blocked router state.
  - Deterministic context preflight no longer recommends broad `pnpm test`/`typecheck`/`lint` fallbacks when package hints are absent, extracts only explicit runnable list or fenced command items (prose mentions are never recommended), and only recommends commands the story validator can run; the skipped-command reason no longer claims a final-validation phase that does not exist.
  - A skipped validation command no longer counts as a passing validation when other commands pass; the summary reports skipped commands honestly and the story does not route to success.
  - The open-pull-request step pushes this run's commits before returning an existing PR URL, so an existing PR is never reported as current while local commits remain unpushed.
  - The open-pull-request step resolves the default branch from the remote-tracking HEAD, then `git ls-remote --symref`, then the local base/default branch, refuses to run from the base or default branch before pushing or calling `gh`, and refuses to push when the default branch cannot be determined.
  - The create-flows README now states that failed blocked-story runs recover with `trailstep retry <workflow-ref> <runName> --failed`, not `trailstep continue`.
- 1d83795: Create-flows sweep hardening:
  
  - Architecture charter research fan-in now binds every settled branch result to the question that branch was dispatched for, so an out-of-order completion or a mislabeled `questionId` can no longer resolve a different (including human-only) question.
  - Story validation commands now run with a bounded 120s timeout instead of no timeout, and timeout failures report the elapsed limit; the previously unreachable timeout formatting is wired to the actual timeout.
  - Removed the dead agent-facing provider-timeout debugging notes from the write-red-tests and implement-green prompts.
  - Deleted the orphaned `story-implementation-contract.md` prompt and its vacuous guard test: it was never injected into any rendered prompt and mixed reviewer guidance into implementer-facing text.
- b68593f: `architectureCharter` now fails closed with `architecture_charter_inventory_unavailable` when a brownfield project has neither `scripts/arch-inventory.ts` nor `.trailstep/arch/architecture-inventory.json`, matching the contract instead of silently building a reduced ledger. Bounded draft correction re-prompts clear the previous correction context so a later routing or coverage correction never carries stale diagnostics or revision text. The human checkpoint message renders each finding's severity label and finding text alongside the required change.
  
  Feature-implementation prompts inject TrailStep's mechanical architecture-rule section only when the target project's own architecture or manifest declares the gate (`arch:check` script, `scripts/arch-inventory.ts`, or an architecture README declaring the gate); projects that declare none receive no TrailStep rule vocabulary. `implement-green` now carries the resolved architecture context itself so the gate applies consistently.
- b68593f: Implementation-flow prompts now carry the regenerated architecture rule section: `N-5` is listed as a strict rule with its one-writer-per-durable-fact fix recipe, and the removed `T-4` report-only rule is no longer part of the rule set. The private `factory/arch` checker also removed T-4, promoted N-5 to strict, and added shared prompt-record and step-output writer seams in core; no public API or runtime behavior changed. N-5's artifact-literal heuristic now skips only dot-leading suffix fragments (so bare filenames still flag) and a committed `--changed` test seeds a duplicate-writer fact to pin its blocking behaviour.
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
- b68593f: Architecture inventory loading fails closed on a cached inventory whose manifest is marked unavailable or whose analyzed roots/ranks are empty, so a degraded cache cannot bypass the inventory failure contract. Mechanical-rule injection now requires an explicit positive TrailStep gate declaration (an `arch:check` script, the repo-local inventory script, or a README that documents a TrailStep gate command); negated or unrelated mentions of "mechanical rules" or an "Architecture gate" heading no longer inject TrailStep rules into other projects.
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
- Updated dependencies [315f582]
- Updated dependencies [28e385b]
- Updated dependencies [ece4599]
- Updated dependencies [86e00f6]
  - @mountain/flows@0.4.0
