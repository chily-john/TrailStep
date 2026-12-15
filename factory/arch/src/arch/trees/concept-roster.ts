/**
 * The naming rosters of the placement doctrine: the N-3 concept glossary (one
 * owning module per cross-cutting concept), the N-4 folder lexicon (which
 * folder names a tree may use), and the per-tree type-distinction tables (which
 * type pairs a tree keeps apart on purpose). The checker's own tree declares
 * one of the latter: not a placement, but the engine's declared type
 * distinctness.
 *
 * Both are manifest data, not rule details: N-3 checks that every concept entry
 * resolves to a module that exports its listed symbols, N-4 checks every folder
 * name under the internal layer against the lexicon, and the generated skill's
 * "where things live" map is derived from the same tables. `ownerPath` is the
 * module that declares the concept TODAY, so the check can run before the
 * glossary placements land. Status is honest: a placement is `needs-move` only
 * when the move is direction-legal, and `unowned` when no module owns the
 * concept yet.
 *
 * A tree that has no cross-cutting concept of its own still needs a home for
 * the pairs N-3 measures as overlapping by member names alone; its roster is
 * the concept its type distinctions belong to, with a reason per pair. PB13
 * landed one such roster per remaining tree rather than leaving the pairs
 * reported.
 *
 * The rosters live with the tree bodies because they are per-tree policy: only
 * the tree that owns a concept declares it, and `treeManifest()` hands a rule
 * just that tree's entries. They share one file because they answer one
 * question (what does a name mean here?) and because the `trees/` folder is at
 * its G5 width gate — a sibling file would add a ninth logical child.
 */

import type { ConceptEntry, FolderLexicon } from "./tree-types.js";

export const CONCEPT_ROSTER = [
  {
    concept: "wait identity and event keys",
    ownerPath: "packages/core/src/internal/run-store/events/wait-events.ts",
    symbols: [
      "readEventBranchId",
      "waitEventBranchId",
      "waitEventKey",
      "WaitCancellationAmbiguity",
      "listPendingWaits",
      "findPendingWaitsById",
      "findLatestPendingWait",
      "readWaitAnswerFile",
      "readWaitQuestion",
    ],
    status: "aligned",
    note: "The E-1 branding target: every wait.* emitter imports this key, never restates an answer-file or step+wait identity.",
  },
  {
    concept: "wait phase behavior",
    ownerPath: "packages/core/src/internal/execution/continuation/run-continuation/wait/wait.ts",
    symbols: [
      "handleResumedWaitPhase",
      "handleWaitPhase",
      "HandleWaitResult",
      "ResumedWaitDetails",
      "WaitingWait",
    ],
    status: "aligned",
    note: "Owner today is the wait/ folder; wait.ts is its front door. The door re-exports its sibling implementations, and removing the barrel is a cleanup order, not a rule. `handleCheckWaitPhase` is no longer in this list because PB17 dropped it from the door: its only importers already named `check-phase.ts` directly, so the concept names the phase entry points the door actually publishes.",
  },
  {
    concept: "retry target selection",
    ownerPath: "packages/core/src/internal/run-store/summaries/latest-unresolved-failure.ts",
    symbols: [
      "LatestUnresolvedFailure",
      "SelectLatestUnresolvedFailureOptions",
      "selectLatestUnresolvedFailure",
    ],
    status: "aligned",
    note: "Correction to amendment §2's target: the selector is shared by run-store/summaries/run-summaries.ts (rank 2) and execution/retry (rank 3). Moving it to internal/execution/retry/ would make run-store import upward (G2), so the move is not direction-legal yet; it stays in run-store until latestFailure leaves the run summary.",
  },
  {
    concept: "run-state classification",
    ownerPath: "packages/core/src/internal/run-store/summaries/classify-run-state.ts",
    symbols: [
      "ClassifyRunStateOptions",
      "RunStateClassification",
      "WatchRunState",
      "classifyRunState",
      "toWatchRunState",
      "PublicWatchRunState",
      "toPublicWatchRunState",
    ],
    status: "aligned",
    note: "A legitimate run-store reader: CLI observe and MCP watch format this result; they must not re-derive terminal/wait/orphan semantics. The classifier folds the trail and run.lock; the track snapshot reader and its shape were removed in P1-C S13.",
  },
  {
    concept: "run-state fold and writer",
    ownerPath: "packages/core/src/internal/run-store/run-state/run-state.ts",
    symbols: [
      "BranchStatus",
      "RunState",
      "RunStateBranch",
      "RunStatus",
      "RunStateWriter",
      "OpenRunStateOptions",
      "openRunState",
      "deriveRunState",
      "reduceRunState",
      "emptyRunState",
      "allocateBranchId",
      "branchKeyOf",
      "matchPlannedBranch",
      "attemptBudget",
      "isWaitAnswered",
      "TrackTerminalKind",
    ],
    status: "aligned",
    note: "The single durable run-state owner: the pure reducer folds the trail, the lock-gated writer is the only appender, and branch identity plus attempt accounting derive from the fold rather than re-reading artifacts.",
    distinctFrom: [
      {
        types: ["RunStateBranch", "BranchState"],
        reason:
          "RunStateBranch is the folded durable branch state derived from events (required output, no scheduling metadata); BranchState is the scheduler's mutable in-memory branch record carrying planPath/branchKey/scheduling metadata and an optional output",
      },
    ],
  },
  {
    concept: "spawn outcome and termination",
    ownerPath: "packages/core/src/internal/execution/agents/agent-process/spawn-outcome.ts",
    symbols: ["spawnWorkingAgentProcess", "withBoundedSettlement"],
    status: "aligned",
    note: "PB5 corrected PA5's proposed target. Construct/consume check: `WorkingAgentProcessResult` is constructed only by the spawn primitive, but its runner is a rank-0 contract consumed by contracts/run-context (rank 0), so moving the declaration into execution would make a rank-0 module import rank 3 (G2) or force run-context to keep the private copy that was the defect. The shape therefore stays in contracts/process; the primitive and the termination it composes now have one home, the agent-process family, and one door (agent-process.ts). argv resolution stays in internal/providers/cli-runtime/process (rank 2) because it resolves a command, not an outcome, and the spawn site imports it downward. The spawn retry pair below is the same split for the retry policy: the untrusted input is rank 0, the resolved policy is the provider band's.",
    distinctFrom: [
      {
        types: ["SpawnRetryPolicyInput", "SpawnRetryPolicy"],
        reason:
          "SpawnRetryPolicyInput's members are optional `unknown` config payload validated at use; SpawnRetryPolicy's are the required numbers left after defaults and validation, so the type is the resolved policy, not the input",
      },
    ],
  },
  {
    concept: "provider contract",
    ownerPath: "packages/core/src/contracts/agents/provider-manifest.types.ts",
    symbols: [
      "TrailStepProviderManifest",
      "TrailStepProviderRegistration",
      "TrailStepProviderPackageDefinition",
    ],
    status: "aligned",
    note: "The serializable contract is rank 0. PB16 deleted the dead `catalog` folder with `ProviderAdapter` and `ProviderSpec`, so no adapter-side duplicate shape remains; the four pairs below are each the rank-0 request/manifest side of a shape the provider band resolves, and the declared reason names the field that separates the two value types. Both pairs that name an adapter-side type were re-checked after the deletion and still resolve: `ProviderWorkingProcessRequest` (contracts/process) and `ProviderModelDiscoverySpec` (internal/providers/manifests) are still exported, so no declared distinction went stale.",
    distinctFrom: [
      {
        types: ["AgentExecutionConfig", "TrailStepProviderHygieneManifest"],
        reason:
          "the manifest's members are optional TrailStepProviderHygieneCapability flag records (with the contextSuppression alias); the execution config's members are the requested values (a tools list, booleans) the renderer turns into those flags",
      },
      {
        types: ["ResolvedAgentExecutionConfig", "TrailStepProviderHygieneManifest"],
        reason:
          "ResolvedAgentExecutionConfig holds the resolved value types (required lists and booleans); the manifest holds optional TrailStepProviderHygieneCapability records, so a resolution result is not a capability declaration",
      },
      {
        types: ["RunContextProviderWorkingProcessRequest", "ProviderWorkingProcessRequest"],
        reason:
          "the adapter request adds `stdin` (the output-repair channel) to the rank-0 run-context request; the contract seam cannot import the provider band, and the run context never writes stdin",
      },
      {
        types: ["TrailStepProviderModelDiscoveryManifest", "ProviderModelDiscoverySpec"],
        reason:
          "`outputParser` is an open `string` on the serializable manifest and the closed ProviderModelDiscoveryOutputParser union on the adapter spec; merging would make the rank-0 contract import the rank-2 provider band",
      },
    ],
  },
  {
    concept: "workflow routing",
    ownerPath: "packages/sub-agents/src/workflows.ts",
    symbols: ["workflows"],
    status: "aligned",
    note: "Routing is declared per package: the pilot owner is this manifest, and `packages/create-flows/src/workflows.ts` mirrors it. Each colocated `workflow-routing.test.ts` proves it three ways (AST step-id inventory, registration coverage, stubbed dry runs), so the route is declared data rather than step.ts do() bodies plus trailstep.workflows. The two pairs below are the route's carrier types: the authored node and its runtime-erased view, and the root-array scheduler's option bag beside one branch's.",
    distinctFrom: [
      {
        types: ["RunnableWorkflowInvocationNode", "WorkflowInvocationNode"],
        reason:
          "WorkflowInvocationNode is the authored node with typed `workflow`/`input` and the `post()` builder; RunnableWorkflowInvocationNode is the runtime-erased view (`workflow: unknown`, `options?: unknown`, no `post`) the continuation can consume",
      },
      {
        types: ["RunContinuationOptions", "RunRootContinuationArraySchedulerOptions"],
        reason:
          "the scheduler's bag carries `nodes`/`rootIsArray`/`workers`/`waitResumeBranches`, one branch's bag carries `node`/`branchId`/`resumeWait`/`returnContinuationArrays`: one is the root array's inputs, the other a single continuation's",
      },
    ],
  },
  {
    concept: "execution policy resolution",
    ownerPath: "packages/core/src/internal/execution/policy/execution-policy.ts",
    symbols: [
      "ExecutionPolicyConfigSource",
      "ResolveExecutionPolicyOptions",
      "resolveExecutionPolicy",
    ],
    status: "aligned",
    note: "The policy/ folder owns resolution: four sources (step, workflow config, global config, role) merged field by field, with each config block validated against the path it was read from. The tier-bag pair is declared distinct rather than shared, because the bag carries one payload type while this request mixes the author's block with config sources.",
    distinctFrom: [
      {
        types: ["PolicyTierBag", "ResolveExecutionPolicyOptions"],
        reason:
          "`PolicyTierBag<TPolicy>` carries one payload type per tier; the resolution request's `step` is an AgentExecutionConfig while `global`/`workflow` are ExecutionPolicyConfigSource records (path + raw block) and it adds `role`, so the tiers are not one bag",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The checker's own N-3 roster: one concept, seven declared distinctions.
 *
 * The engine's graph shapes (`Engine*`) mirror the tree policy's shapes by
 * design, because the engine is deliberately neutral: nothing under
 * `engine/` may embed a project path, a package name, or a folder name, and
 * `portability.test.ts` enforces that. Articulating the policy types
 * structurally is exactly how the manifest reaches the engine without an
 * import, so the mirror is the contract, not a copy that drifted.
 *
 * RV2's triage scored four mirror pairs 1.00 and called them merges; merging
 * would point `engine/` at `trees/`, which is the one edge the neutrality
 * rule forbids. They are declared distinct here instead of hidden, and N-3
 * reports a declaration as stale the moment the pair stops existing or stops
 * overlapping — so the reason, not an allowlist, is what keeps them quiet.
 *
 * PB13 finished the rest of RV2's triage: `AdapterSpec` was the hand-rolled
 * subset inside `engine/graph`, so it is now projected from
 * `EngineLanguageAdapter` (one declaration, same folder, no policy edge)
 * instead of being declared distinct. The ranked/unranked cross-pairs are real
 * distinctions whose separating member is `allowedImportRanks`, and
 * `ParseError`/`DiagnosticOrigin` share only the generic position triple.
 */
export const FACTORY_ARCH_CONCEPT_ROSTER = [
  {
    concept: "engine graph vocabulary",
    ownerPath: "factory/arch/src/arch/engine/graph/graph-types.ts",
    symbols: ["EngineLanguageAdapter", "EngineRank", "EngineRankGroup", "EngineUnrankedGroup"],
    status: "aligned",
    note: "Every repository-specific value arrives through EngineManifest; the tree policy's LanguageAdapter/RankLayer/RankGroup/UnrankedGroup satisfy these shapes structurally. The mirrors and the two cross-pairs are declared distinct below rather than merged, each with the field that separates it.",
    distinctFrom: [
      {
        types: ["EngineLanguageAdapter", "LanguageAdapter"],
        reason:
          "engine graph types are structurally parallel to tree policy by design; merging would make the engine depend on trees",
      },
      {
        types: ["EngineRank", "RankLayer"],
        reason:
          "engine graph types are structurally parallel to tree policy by design; merging would make the engine depend on trees",
      },
      {
        types: ["EngineRankGroup", "RankGroup"],
        reason:
          "engine graph types are structurally parallel to tree policy by design; merging would make the engine depend on trees",
      },
      {
        types: ["EngineUnrankedGroup", "UnrankedGroup"],
        reason:
          "engine graph types are structurally parallel to tree policy by design; merging would make the engine depend on trees",
      },
      {
        types: ["EngineUnrankedGroup", "RankGroup"],
        reason:
          "EngineUnrankedGroup carries `allowedImportRanks` (which ranks may import the group) while RankGroup is a ranked group's membership only; the pair is an unranked mirror beside a ranked entry, not a copy",
      },
      {
        types: ["EngineRankGroup", "UnrankedGroup"],
        reason:
          "UnrankedGroup carries `allowedImportRanks`; EngineRankGroup is the ranked mirror with no allowance field, so merging would erase the import permission the unranked side owns",
      },
      {
        types: ["DiagnosticOrigin", "ParseError"],
        reason:
          "the three shared members are the generic position triple (file/line/column); ParseError adds the parser's `message`, while DiagnosticOrigin is the rule kernel's location-only record for pointing one diagnostic at another origin",
      },
    ],
  },
  {
    concept: "expiring declaration",
    ownerPath: "factory/arch/src/arch/manifest.ts",
    symbols: ["TestQualityDeclaration", "TestQualityPolicy"],
    status: "aligned",
    note: "Both allowlists use the V-10 exception vocabulary on purpose — an expiring, reviewed exception names a path, a reason, an OI/BH finding and an expiry. They are separate declarations because they license different things: a folder name is licensed for a whole subtree by basename, a test-quality finding is licensed for one file and one closed check, so merging them would let one exemption silence the other rule.",
    distinctFrom: [
      {
        types: ["FolderNameDeclaration", "TestQualityDeclaration"],
        reason:
          "FolderNameDeclaration licenses a folder *basename* (N-4's lexicon, per subtree) while TestQualityDeclaration licenses one file and one `TestQualityCheck` (T-3/T-4); the shared members are the exception vocabulary, not one concept, and merging would widen a folder licence to a test finding",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The cli tree's roster: the invocation seams its commands are built from.
 *
 * The entry options, the resolved command context, the two agent-config flows
 * and the two workflow-resolution results all carry the same infrastructure
 * seams, so N-3 scores them as overlapping shapes. Each declared pair below is
 * a different contract, and the reason names the member that makes it so.
 */
export const CLI_CONCEPT_ROSTER = [
  {
    concept: "command invocation seams",
    ownerPath: "packages/cli/src/invocation/invocation.types.ts",
    symbols: ["TrailStepMainOptions", "AmbientProcess"],
    status: "aligned",
    note: "The entry options and the resolved command context are the two ends of one invocation: callers override what they need, commands receive what was resolved. The config flows and the resolution results are separate contracts that share seam names only.",
    distinctFrom: [
      {
        types: ["AgentSetupWizardOptions", "ConfigureLiteralAgentTargetOptions"],
        reason:
          "AgentSetupWizardOptions adds `agentName` and `config` — the seed state the wizard starts from — on top of the same six infrastructure seams; the literal-target flow starts from the config file it rewrites instead",
      },
      {
        types: ["ResolvedBundleWorkflow", "ResolvedWorkflowReference"],
        reason:
          "ResolvedWorkflowReference carries the optional `notFoundMessage` and a general `WorkflowReference`; a bundle result is already found and narrows `workflowRef` to BundleWorkflowReference, so merging would widen the bundle lane's ref type",
      },
      {
        types: ["CliCommandContext", "TrailStepMainOptions"],
        reason:
          "TrailStepMainOptions is the caller's optional overrides (`io?: Partial<TrailStepCliIo>`, plus `argv`); CliCommandContext is the resolved context (`cwd`/`io` required, plus `providerBinaryResolver`), so merging would force every command to handle absent `io`",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The create-flows tree's roster: the proposal stages and the strategy steps.
 *
 * A proposal exists as the authored schema payload, its rendered markdown, the
 * authoring `Document` handles written to disk, and the recon candidate
 * questions that precede all three; the four share member names because they
 * describe the same three parts, never the same value types. The strategy
 * steps are four agents whose inputs share the feature doc and rulings but
 * differ in the one document each judges or produces.
 */
export const CREATE_FLOWS_CONCEPT_ROSTER = [
  {
    concept: "architecture charter proposal artifacts",
    ownerPath: "packages/create-flows/src/architecture-charter/shared/schemas.ts",
    symbols: [
      "ArchitectureProposal",
      "DraftOpenQuestion",
      "ArchitectureCharterInput",
      "ArchitectureCharterPublishedOutput",
    ],
    status: "aligned",
    note: "The proposal is carried in stages on purpose — recon candidates, the authored schema payload, its rendered markdown, and the persisted Document handles. The declared pairs below record the value type that separates each stage.",
    distinctFrom: [
      {
        types: ["ArchitectureCandidateQuestion", "DraftOpenQuestion"],
        reason:
          "DraftOpenQuestion requires `kind` and `relatedDecisionIds` and names its answer `resolution`; the recon candidate requires `answerability` and only `proposedResolution`, before any decision ids exist",
      },
      {
        types: ["ArchitectureProposal", "RenderedProposal"],
        reason:
          "RenderedProposal.charter is rendered markdown and its `decisions` are RenderedDecision text; ArchitectureProposal.charter is the structured ArchitectureCharterSections and its decisions are the authored schema records",
      },
      {
        types: ["ArchitectureProposal", "ProposalArtifacts"],
        reason:
          "ProposalArtifacts holds authoring `Document` handles (a document per decision); ArchitectureProposal holds the typed schema payload those documents are rendered from",
      },
      {
        types: ["ProposalArtifacts", "RenderedProposal"],
        reason:
          "RenderedProposal is markdown strings and ProposalArtifacts is authoring `Document` handles; both are produced from the structured ArchitectureProposal and neither can stand in for it",
      },
    ],
  },
  {
    concept: "feature strategy step inputs",
    ownerPath: "packages/create-flows/src/feature-implementation/shared/step-io.types.ts",
    symbols: ["ImplementGreenOutput", "WriteRedTestsOutput", "ExploreStoryOutput"],
    status: "aligned",
    note: "The planner, the reviewer, the failed-review router and the slicer each carry the feature doc and the architecture rulings; the declared pairs record the document that makes each input that step's own.",
    distinctFrom: [
      {
        types: ["CreateOrImproveImplementationStrategyInput", "ReviewImplementationStrategyInput"],
        reason:
          "the planner's input carries `previousReview` to improve against; the reviewer's input carries the `implementationStrategy` Document it judges — writer vs judge",
      },
      {
        types: ["ReviewImplementationStrategyInput", "RouteFailedReviewInput"],
        reason:
          "the router's input carries the failing `review` it routes and no `architectureContext`; the reviewer's input renders `architectureContext` to judge the strategy",
      },
      {
        types: ["ReviewImplementationStrategyInput", "SliceImplementationStoriesInput"],
        reason:
          "the reviewer's input carries `attempt`, the proposal attempt it judges; the slicer reads the approved strategy and rulings with no attempt counter",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The mcp tree's roster: the tool definition its registry and its loader share.
 *
 * A listed tool is a name, a description and a JSON input schema; a per-workflow
 * tool adds the ref the server presets on dispatch. The loader cannot point at
 * the registry's declaration because `server.ts` imports the loader — the pair
 * is declared distinct rather than merged into a cycle.
 */
export const MCP_CONCEPT_ROSTER = [
  {
    concept: "MCP tool definition",
    ownerPath: "packages/mcp/src/server.ts",
    symbols: ["McpToolDefinition", "tools"],
    status: "aligned",
    note: "Every listed tool is a name, description and JSON input schema; the per-workflow loader produces the same shape plus the ref it was generated for.",
    distinctFrom: [
      {
        types: ["McpToolDefinition", "PerWorkflowToolDefinition"],
        reason:
          "PerWorkflowToolDefinition adds `workflowRef`, the ref the server presets on dispatch; server.ts imports tools/per_workflow.ts, so pointing the loader at McpToolDefinition would close a server -> tools -> per_workflow -> server cycle",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The sub-agents tree's roster: the delegate request and its batch form.
 *
 * The single delegate input, its normalized form and the parallel batch share
 * the request vocabulary (`task`/`tasks`, `mode`, `worktree`). The batch is not
 * one delegate input — it fans out — so the pair below is declared distinct,
 * while one task's input is the delegate input plus its branch identity and is
 * declared as extending it.
 */
export const SUB_AGENTS_CONCEPT_ROSTER = [
  {
    concept: "delegate input contract",
    ownerPath: "packages/sub-agents/src/delegate/schema.ts",
    symbols: ["DelegateInput", "NormalizedDelegateInput", "DelegateWorkflowDefaults"],
    status: "aligned",
    note: "One delegate request, its normalized form, and the parallel batch that fans it out. Normalization resolves `mode`/`maxTurns`/`summarize`; the batch keeps `tasks` because each task may carry its own mode.",
    distinctFrom: [
      {
        types: ["DelegateInput", "DelegateParallelInput"],
        reason:
          "DelegateParallelInput carries `tasks` as a batch and no `task`/`mode`; each task supplies its own `mode`, so the batch request is not one delegate input",
      },
      {
        types: ["DelegateParallelInput", "NormalizedDelegateInput"],
        reason:
          "NormalizedDelegateInput has required `mode`/`maxTurns`/`summarize` and one `task`; the parallel input is the untrusted batch carrying `tasks`",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The N-4 folder lexicon for the core tree (placement-doctrine amendment §6's
 * naming metric, landed by PA6).
 *
 * A term licenses its folder basenames exactly; it never licenses a compound by
 * prefix (`spawn` does not license `spawn-outcome`). The eight concept terms
 * mirror §2's glossary plus execution policy resolution, so the lexicon and the
 * roster cannot describe different vocabularies; `concept-roster.test.ts` pins
 * that set equality.
 *
 * `workflow` is the one deliberate addition. §2's seventh concept is workflow
 * routing, `authoring/workflow` ships the name, and the capability list alone
 * could not name the concept — so the term is declared here with its why rather
 * than invented at the call site.
 *
 * PB15 closed the pilot's gap without renaming a folder: RV4 reviewed every
 * N-4 report and found the lexicon — not the tree — wrong: 43 legitimate
 * capability names, plus one dead folder a sibling order deletes. The
 * capability terms below license those names; no per-folder declaration hides
 * one. `extraMechanismNames` extends S-5's ban list with the two words that
 * only make sense as a mechanism below a concept folder; S-5 keeps its own
 * list, and the validator keeps them disjoint.
 */
export const FOLDER_LEXICON = {
  reviewedOn: "2026-12-12",
  terms: [
    {
      concept: "wait identity and event keys",
      names: ["events"],
      note: "The owner is run-store/events/wait-events.ts, so the folder that names wait identity is events/. Every wait.* emitter imports the key from there instead of restating it.",
    },
    {
      concept: "wait phase behavior",
      names: ["wait"],
      note: "The phase owner under run-continuation/. Identity comes from run-store/events; this folder decides the phase, never the key.",
    },
    {
      concept: "retry target selection",
      names: ["retry"],
      note: "The selector still lives in run-store/summaries (the N-3 roster records why the move is not direction-legal yet); retry/ is the name the fix pass lands it in.",
    },
    {
      concept: "run-state classification",
      names: ["summaries"],
      note: "A legitimate reader: classification and the run summary. summaries/ must not decide retry selection — that decoy is exactly what the 3.0 naming score measured.",
    },
    {
      concept: "run-state fold and writer",
      names: ["run-state"],
      note: "The single run-state owner: the event fold, the lock-gated writer, branch identity, and attempt accounting.",
    },
    {
      concept: "spawn outcome and termination",
      names: ["spawn"],
      note: "No spawn/ folder exists yet. The roster's move target is a spawn-outcome module beside the spawn helper; the fix pass adds that compound name deliberately, with its own note.",
    },
    {
      concept: "provider contract",
      names: ["provider", "manifests"],
      note: "The serializable contract is rank 0 (contracts/agents/provider-manifest.types.ts); provider/ and manifests/ are its adapter-side readers and must never restate it.",
    },
    {
      concept: "workflow routing",
      names: ["workflow", "scheduler"],
      note: "workflow is added deliberately: authoring/workflow ships the name and §2's seventh concept is workflow routing, which the capability list alone could not name. scheduler/ executes a route in core; R-1 makes the route itself declared data, owned by the per-package workflows manifests.",
    },
    {
      concept: "execution policy resolution",
      names: ["policy"],
      note: "policy/ resolves the four execution sources field by field and validates each config block against its own path; the name was already licensed as a flow noun and now names the concept its owner declares.",
    },
    {
      concept: null,
      names: [
        "contracts",
        "artifacts",
        "run-store",
        "run-context",
        "execution",
        "evidence",
        "directory",
        "lifecycle",
      ],
      note: "Band and store nouns: the run directory, its artifacts and lifecycle, the rank-2/3 bands, and the rank-0 contract surface.",
    },
    {
      concept: null,
      names: [
        "resume",
        "continuation",
        "cancellation",
        "interactive",
        "failures",
        "provenance",
        "handoff",
        "invocation",
        "outcome",
        "initialization",
      ],
      note: "Flow nouns: the continuation/resume paths, cancellation, the interactive session, failures, and the run-workflow decision seams (handoff, invocation, outcome, initialization).",
    },
    {
      concept: null,
      names: ["targeting", "agent-process", "working-agent", "built-in-steps", "sub-prompts"],
      note: "Agent nouns: targeting, the working agent and the process it manages, the built-in steps, and the sub-prompts the delegate lane composes.",
    },
    {
      concept: null,
      names: ["policies", "prompt-composition", "prompt-template", "shape", "step"],
      note: "Authoring nouns: policies/ (retry and timeout policy shapes and their resolvers), prompt-composition/ (loading the prompt files a step's prompt.ts names), prompt-template/ (the `promptTemplate(path)` source), shape/ (shape/schema builders and scalar coercion), step/ (the authored step node and its continuation types). Because a term licenses its basename at any depth, `step` also licenses run-continuation/step — the runtime step state (attempt, attempt history, failures) beside the authored node.",
    },
    {
      concept: null,
      names: ["archive", "inspect", "list", "projection", "retrieve", "source-link"],
      note: "Evidence nouns: archive/ (the on-disk archive manifest and bounded scans), inspect/ (one run's RunEvidence inspection), list/ (evidence across runs with coverage), projection/ (events projected into the query shape, redaction included), retrieve/ (resolving one evidence source ref), source-link/ (that ref as a concrete file link).",
    },
    {
      concept: null,
      names: [
        "adapter-agent",
        "attempts",
        "child-process",
        "custom-provider",
        "interactive-agent",
        "liveness",
        "manifest-provider",
        "prompts",
        "targets",
      ],
      note: "Agent lane nouns: adapter-agent/ (one adapter step), agent-process/child-process/ (bounded settlement, tree termination, live children), agent-process/custom-provider/ (caller-declared argv), agent-process/interactive-agent/ (launching and running an interactive command), working-agent/attempts/ (the attempt log and its stderr artifact), working-agent/liveness/ (the progress tracker), working-agent/prompts/ (the single-shot and two-phase prompt builders), working-agent/targets/ (one target attempt and its failure summary). `custom-provider` licenses two folders: the arg renderer under agent-process/ and the working-agent target family that builds its args and runs it.",
    },
    {
      concept: null,
      names: [
        "dispatch-agent-step",
        "dispatch-provenance",
        "interactive-session",
        "reattach-in-progress-step",
        "replay",
        "replay-completed-steps",
        "replay-to-failed-step",
        "replay-to-waiting-step",
        "resolve-step-output-schema",
        "run-lock",
        "step-agent-files",
        "step-agent-output",
        "step-phases",
      ],
      note: "Step and resume nouns: dispatch-agent-step/ (dispatching an agent step), step-agent-files/ and step-agent-output/ (the per-step file layout and the captured-output reader both agent paths share), dispatch-provenance/ (the provenance one dispatch records), step-phases/ (the phase loop with its control, cwd and display), resolve-step-output-schema/ (a phase's effective output schema), interactive-session/ (the completion protocol dispatch and resume share), run-lock/ (the run lock), and the resume paths: reattach-in-progress-step/, replay-completed-steps/, replay-to-failed-step/, replay-to-waiting-step/, plus sub-prompts/replay/ (the sub-prompt fingerprint and its completed-event lookup).",
    },
    {
      concept: null,
      names: [
        "agent-mappings",
        "cli-runtime",
        "config-sections",
        "envelopes",
        "mcp-config",
        "parse-trailstep-config",
        "process",
        "provider-registrations",
      ],
      note: "Provider configuration nouns: cli-runtime/ (the CLI provider runtime band — its output envelopes and its spawn-boundary command resolution), envelopes/ (extracting metadata and output from CLI text), process/ (resolving the argv a spawn boundary runs), mcp-config/ (layered tool directories, ordered serialization, structural validation), targeting/parse-trailstep-config/ (the config parser front door) with config-sections/ (the settings, storage and MCP section parsers), provider-registrations/ (the legacy customProviders parser and the cross-section reference validator), and agent-mappings/ (agent targets, the agent and workflow mapping parsers, and reference expansion).",
    },
  ],
  declarations: [],
  extraMechanismNames: ["shared", "types"],
} as const satisfies FolderLexicon;
