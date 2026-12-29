/**
 * The policy-content pin: every silencing surface in the registry, written out
 * as a literal table.
 *
 * A scorecard number can fall by editing policy instead of code: a thirteenth
 * coverage deferral, a narrower `include`, a rewritten `sourceOutOfScope`
 * reason, a re-labelled docGroup, a demoted rule, a widened budget. Each edit
 * arrives as a small, plausible literal, so this file makes every one of them
 * a failing test whose diff a reviewer can read.
 *
 * The expected values below are literals, never derived from the object under
 * test: reading the registry back into its own expectation would pin nothing.
 * The body table covers the whole tree — rank ladders, unranked budgets,
 * declared adapters/extensions and doc overrides — and the field-coverage
 * assertion makes a future `ArchTree` field fail until it is pinned here. The
 * existing pins stay (`report.test.ts` pins ids, layers, gates, edges and the
 * analyzed set; `manifest.test.ts` pins the rule table and the conventions)
 * — this file owns the per-tree *bodies* and the shared silencing surfaces, so
 * do not delete an old assertion to avoid the duplication.
 */

import {
  type ArchTree,
  type LanguageAdapter,
  type RankLayer,
  type TreeExclude,
  type TreeGate,
  treeSourceExtensions,
  type UnrankedGroup,
} from "@mountain/policy";
import { describe, expect, it } from "vitest";
import {
  type ArchConventions,
  type ConceptEntry,
  type FactDeclaration,
  type FolderLexicon,
  manifest,
  type RuleHomeEntry,
} from "./manifest.js";

/** One tree's whole body as the registry declares it, absent optionals made explicit. */
interface PinnedTreeBody {
  readonly id: string;
  readonly layer: string;
  readonly root: string;
  readonly tsconfig: string | undefined;
  readonly include: readonly string[];
  readonly exclude: readonly TreeExclude[];
  /** The *declared* value; `null` means the default set applies. */
  readonly sourceExtensions: readonly string[] | null;
  readonly adapters: readonly LanguageAdapter[];
  readonly gate: TreeGate;
  readonly ranks: readonly RankLayer[];
  readonly unrankedGroups: readonly UnrankedGroup[];
  readonly dispatchers: readonly string[];
  readonly typeOnlyFamilies: readonly string[];
  readonly contractFamilyRoots: readonly string[];
  /** The N-3 roster; only core declares one today, so the field is optional. */
  readonly concepts?: readonly ConceptEntry[];
  /** Charter P3-D facts; only core declares a table today. */
  readonly facts?: readonly FactDeclaration[];
  /** Charter P3-D rule homes; only core declares them today. */
  readonly ruleHomes?: readonly RuleHomeEntry[];
  /** The N-4 lexicon; only core declares one today, so the field is optional. */
  readonly folderLexicon?: FolderLexicon;
  readonly conventions: ArchConventions;
  /** The tree's own override; `null` means the shared manifest default applies. */
  readonly docUri: string | null;
}

/**
 * The field names the pin must cover, written out rather than read from the
 * object under test. `observedTreeFields` compares this literal to the union of
 * the trees' own fields, so a new populated `ArchTree` field fails the pin
 * until the body table above and this list name it.
 */
const PINNED_TREE_FIELDS = [
  "id",
  "layer",
  "root",
  "tsconfig",
  "include",
  "exclude",
  "sourceExtensions",
  "adapters",
  "gate",
  "ranks",
  "unrankedGroups",
  "dispatchers",
  "typeOnlyFamilies",
  "contractFamilyRoots",
  "concepts",
  "facts",
  "ruleHomes",
  "folderLexicon",
  "conventions",
  "docUri",
] as const;

/** The default source-extension set, written out so a default change fails the pin. */
const PINNED_DEFAULT_SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;

/**
 * The shared doc URI, written out so a default change fails the pin. The body
 * table pins each tree's override (all `null` today); this is the value a tree
 * without one actually emits.
 */
const PINNED_DOC_URI = "viking://resources/trailstep/docs/architecture/codebase-architecture.md";

/** The vocabulary the rule layer reads; every field is policy, not a rule detail. */
const PINNED_CONVENTIONS = {
  internalFolder: "internal",
  publicSurfaceFolder: "api",
  crossCuttingTestFolder: "test",
  testSuffix: ".test.ts",
  typeOnlySuffix: ".types.ts",
  schemaSuffix: ".schema.ts",
  fixtureFolderNames: ["fixtures", "__fixtures__"],
  bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
  reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
  repeatedPrefixThreshold: 3,
  ncaCandidateDepth: 2,
  packageRootBucket: "(root)",
  conceptOverlap: { threshold: 0.7, minimumMembers: 3 },
} as const satisfies ArchConventions;

/**
 * Core's four-rank ladder, copied from `core-trees.ts` rather than read back
 * from the object under test. Rank 2 and rank 3 carry the §8.1 closed bands.
 */
const _PINNED_CORE_RANKS = [
  {
    rank: 0,
    docGroups: ["json", "contracts"],
    forbiddenPeers: [],
    groups: [
      { name: "json", root: "engine/core/src/json", targetGroup: "json" },
      { name: "contracts", root: "engine/core/src/contracts", targetGroup: "contracts" },
    ],
  },
  {
    rank: 1,
    docGroups: ["authoring"],
    forbiddenPeers: [],
    groups: [
      {
        name: "authoring",
        root: "engine/core/src/internal/authoring",
        targetGroup: "authoring",
      },
    ],
  },
  {
    rank: 2,
    docGroups: ["providers", "run-store"],
    forbiddenPeers: [{ from: "providers", to: "run-store" }],
    groups: [
      {
        name: "manifests",
        root: "engine/core/src/internal/providers/manifests",
        targetGroup: "providers",
      },
      {
        name: "targeting",
        root: "engine/core/src/internal/providers/targeting",
        targetGroup: "providers",
      },
      {
        name: "cli-runtime",
        root: "engine/core/src/internal/providers/cli-runtime",
        targetGroup: "providers",
      },
      {
        name: "mcp-config",
        root: "engine/core/src/internal/providers/mcp-config",
        targetGroup: "providers",
      },
      {
        name: "run-store",
        root: "engine/core/src/internal/run-store",
        targetGroup: "run-store",
      },
    ],
  },
  {
    rank: 3,
    docGroups: ["execution", "evidence"],
    forbiddenPeers: [{ from: "execution", to: "evidence" }],
    groups: [
      {
        name: "execution",
        root: "engine/core/src/internal/execution",
        targetGroup: "execution",
      },
      {
        name: "evidence",
        root: "engine/core/src/internal/evidence",
        targetGroup: "evidence",
      },
    ],
  },
] as const satisfies readonly RankLayer[];

/** `deprecations` is §8.1's one unranked leaf. */
const _PINNED_CORE_UNRANKED_GROUPS = [
  {
    name: "deprecations",
    root: "engine/core/src/deprecations",
    targetGroup: "deprecations",
    allowedImportRanks: [0],
  },
] as const satisfies readonly UnrankedGroup[];

/** The N-3 concept roster, copied from `concept-roster.ts` rather than read back. */
const _PINNED_CORE_CONCEPTS = [
  {
    concept: "wait identity and event keys",
    ownerPath: "engine/core/src/internal/run-store/events/wait-events.ts",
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
    ownerPath: "engine/core/src/internal/execution/continuation/run-continuation/wait/wait.ts",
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
    ownerPath: "engine/core/src/internal/run-store/summaries/latest-unresolved-failure.ts",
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
    ownerPath: "engine/core/src/internal/run-store/summaries/classify-run-state.ts",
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
    ownerPath: "engine/core/src/internal/run-store/run-state/run-state.ts",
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
    ownerPath: "engine/core/src/internal/execution/agents/agent-process/spawn-outcome.ts",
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
    ownerPath: "engine/core/src/contracts/agents/provider-manifest.types.ts",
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
    ownerPath: "mountain/sub-agents/src/workflows.ts",
    symbols: ["workflows"],
    status: "aligned",
    note: "Routing is declared per package: the pilot owner is this manifest, and `mountain/flows/src/workflows.ts` mirrors it. Each colocated `workflow-routing.test.ts` proves it three ways (AST step-id inventory, registration coverage, stubbed dry runs), so the route is declared data rather than step.ts do() bodies plus trailstep.workflows. The two pairs below are the route's carrier types: the authored node and its runtime-erased view, and the root-array scheduler's option bag beside one branch's.",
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
    ownerPath: "engine/core/src/internal/execution/policy/execution-policy.ts",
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
 * The checker's own N-3 roster, copied rather than read back. One concept and
 * seven declared distinctions: PB10 records why the engine's graph mirrors
 * must not be merged, PB13 adds the ranked/unranked cross-pairs and the parse
 * error's position triple, so the pin makes the reasons and their exact pair
 * names a review surface instead of a rule detail.
 */
const _PINNED_FACTORY_ARCH_CONCEPTS = [
  {
    concept: "engine graph vocabulary",
    ownerPath: "mountain/arch/src/arch/engine/graph/graph-types.ts",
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
    ownerPath: "mountain/arch/src/arch/manifest.ts",
    symbols: ["TestQualityDeclaration", "TestQualityPolicy"],
    status: "aligned",
    note: "Both allowlists use the V-10 exception vocabulary on purpose — an expiring, reviewed exception names a path, a reason, an OI/BH finding and an expiry. They are separate declarations because they license different things: a folder name is licensed for a whole subtree by basename, a test-quality finding is licensed for one file and one closed check, so merging them would let one exemption silence the other rule.",
    distinctFrom: [
      {
        types: ["FolderNameDeclaration", "TestQualityDeclaration"],
        reason:
          "FolderNameDeclaration licenses a folder *basename* (N-4's lexicon, per subtree) while TestQualityDeclaration licenses one file and one `TestQualityCheck` (T-3); the shared members are the exception vocabulary, not one concept, and merging would widen a folder licence to a test finding",
      },
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The cli tree's N-3 roster, copied rather than read back: PB13 declares why
 * the invocation seams are separate contracts rather than one restated shape,
 * so the pin makes the pair names and their reasons a review surface.
 */
const _PINNED_CLI_CONCEPTS = [
  {
    concept: "command invocation seams",
    ownerPath: "engine/cli/src/invocation/invocation.types.ts",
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
 * The create-flows tree's N-3 roster, copied rather than read back: PB13
 * declares why the proposal stages and the four strategy step inputs differ
 * beyond their shared member names, so the pin makes those reasons a surface.
 */
const _PINNED_CREATE_FLOWS_CONCEPTS = [
  {
    concept: "architecture charter proposal artifacts",
    ownerPath: "mountain/flows/src/architecture-charter/shared/schemas.ts",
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
    ownerPath: "mountain/flows/src/feature-implementation/shared/step-io.types.ts",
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
 * The mcp tree's N-3 roster, copied rather than read back: the fixed six static
 * tools share the one MCP tool definition shape; no per-workflow tools exist.
 */
const _PINNED_MCP_CONCEPTS = [
  {
    concept: "MCP tool definition",
    ownerPath: "engine/mcp/src/server.ts",
    symbols: ["McpToolDefinition", "tools"],
    status: "aligned",
    note: "Every listed tool is one of the fixed six static tools: a name, description and JSON input/output schema.",
    distinctFrom: [],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The sub-agents tree's N-3 roster, copied rather than read back: one task's
 * input extends the delegate input, while the batch that fans it out carries
 * `tasks` and is declared distinct for that reason.
 */
const _PINNED_SUB_AGENTS_CONCEPTS = [
  {
    concept: "delegate input contract",
    ownerPath: "mountain/sub-agents/src/delegate/schema.ts",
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
 * The N-4 folder lexicon, copied from `concept-roster.ts` rather than read
 * back. Every term licenses its names exactly, so the pin is the review surface
 * for a name that suddenly becomes legal.
 */
const _PINNED_FOLDER_LEXICON = {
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

/** The cli tree's eight-rank ladder, copied from `cli-tree.ts`. */
const _PINNED_CLI_RANKS = [
  {
    rank: 0,
    docGroups: ["contract"],
    forbiddenPeers: [],
    groups: [
      {
        name: "command-contract",
        root: "engine/cli/src/internal/command-contract",
        targetGroup: "contract",
      },
      {
        name: "workflow-vocabulary",
        root: "engine/cli/src/internal/workflow-vocabulary",
        targetGroup: "contract",
      },
    ],
  },
  {
    rank: 1,
    docGroups: ["project"],
    forbiddenPeers: [],
    groups: [{ name: "project", root: "engine/cli/src/internal/project", targetGroup: "project" }],
  },
  {
    rank: 2,
    docGroups: ["packages"],
    forbiddenPeers: [],
    groups: [
      { name: "packages", root: "engine/cli/src/internal/packages", targetGroup: "packages" },
    ],
  },
  {
    rank: 3,
    docGroups: ["workflows"],
    forbiddenPeers: [],
    groups: [
      {
        name: "workflows",
        root: "engine/cli/src/internal/workflows",
        targetGroup: "workflows",
      },
    ],
  },
  {
    rank: 4,
    docGroups: ["agents"],
    forbiddenPeers: [],
    groups: [{ name: "agents", root: "engine/cli/src/internal/agents", targetGroup: "agents" }],
  },
  {
    rank: 5,
    docGroups: ["notices"],
    forbiddenPeers: [],
    groups: [{ name: "notices", root: "engine/cli/src/internal/notices", targetGroup: "notices" }],
  },
  {
    rank: 6,
    docGroups: ["commands"],
    forbiddenPeers: [],
    groups: [
      {
        name: "run-lifecycle",
        root: "engine/cli/src/internal/commands/run-lifecycle",
        targetGroup: "commands",
      },
      {
        name: "run-control",
        root: "engine/cli/src/internal/commands/run-control",
        targetGroup: "commands",
      },
      {
        name: "workflow-library",
        root: "engine/cli/src/internal/commands/workflow-library",
        targetGroup: "commands",
      },
      {
        name: "project-maintenance",
        root: "engine/cli/src/internal/commands/project-maintenance",
        targetGroup: "commands",
      },
      {
        name: "integrations",
        root: "engine/cli/src/internal/commands/integrations",
        targetGroup: "commands",
      },
    ],
  },
  {
    rank: 7,
    docGroups: ["registry"],
    forbiddenPeers: [],
    groups: [
      {
        name: "registry",
        root: "engine/cli/src/internal/commands/registry",
        targetGroup: "registry",
      },
    ],
  },
] as const satisfies readonly RankLayer[];

/** The cli tree's three unranked leaves, each with its full import budget. */
const _PINNED_CLI_UNRANKED_GROUPS = [
  {
    name: "input",
    root: "engine/cli/src/internal/commands/input",
    targetGroup: "command-contract",
    allowedImportRanks: [],
  },
  {
    name: "observe",
    root: "engine/cli/src/internal/commands/observe",
    targetGroup: "command-contract",
    allowedImportRanks: [0],
  },
  {
    name: "test-support",
    root: "engine/cli/src/test-support",
    targetGroup: "command-contract",
    allowedImportRanks: [],
  },
] as const satisfies readonly UnrankedGroup[];

/** create-flows' five-rank ladder, copied from `create-flows-tree.ts`. */
const _PINNED_CREATE_FLOWS_RANKS = [
  {
    rank: 0,
    docGroups: ["shared"],
    forbiddenPeers: [],
    groups: [{ name: "shared", root: "mountain/flows/src/shared", targetGroup: "shared" }],
  },
  {
    rank: 1,
    docGroups: ["story-loop"],
    forbiddenPeers: [],
    groups: [
      {
        name: "story",
        root: "mountain/flows/src/feature-implementation/steps/story",
        targetGroup: "story-loop",
      },
      {
        name: "review",
        root: "mountain/flows/src/feature-implementation/steps/review",
        targetGroup: "story-loop",
      },
    ],
  },
  {
    rank: 2,
    docGroups: ["strategy"],
    forbiddenPeers: [],
    groups: [
      {
        name: "strategy",
        root: "mountain/flows/src/feature-implementation/steps/strategy",
        targetGroup: "strategy",
      },
    ],
  },
  {
    rank: 3,
    docGroups: ["bootstrap"],
    forbiddenPeers: [],
    groups: [
      {
        name: "bootstrap",
        root: "mountain/flows/src/feature-implementation/steps/bootstrap",
        targetGroup: "bootstrap",
      },
    ],
  },
  {
    rank: 4,
    docGroups: ["systems"],
    forbiddenPeers: [],
    groups: [
      {
        name: "architecture-charter",
        root: "mountain/flows/src/architecture-charter",
        targetGroup: "systems",
      },
      {
        name: "grill-it-away",
        root: "mountain/flows/src/grill-it-away",
        targetGroup: "systems",
      },
      {
        name: "orchestrator",
        root: "mountain/flows/src/orchestrator",
        targetGroup: "systems",
      },
      {
        name: "take-it-away",
        root: "mountain/flows/src/take-it-away",
        targetGroup: "systems",
      },
    ],
  },
] as const satisfies readonly RankLayer[];

/**
 * All thirteen tree bodies, in registry order (the scorecard, SARIF and the
 * generated skill all emit in it). `include` widens the analyzed set beyond
 * tsconfig; `exclude` and `dispatchers` are the only other ways a tree can
 * change what is measured or what a cycle is allowed to be. `adapters` is the
 * declared non-TypeScript import surface; it is data the rules never see. The
 * full rank ladder and unranked budgets are here because a non-core rank change
 * was the PF2 advisory's second silencing surface, and `sourceExtensions`/
 * `docUri` stay the *declared* value (`null` when absent) so a default change is
 * not hidden inside an effective-value clone. Every absent list is written as
 * `[]` because "absent" and "empty" are the same policy.
 */
const PINNED_TREES = [
  {
    id: "core",
    layer: "runtime",
    root: "engine/core",
    tsconfig: "engine/core/tsconfig.json",
    include: ["test/**/*.ts"],
    gate: "block",
    ranks: [
      {
        rank: 0,
        docGroups: ["json", "contracts"],
        forbiddenPeers: [],
        groups: [
          {
            name: "json",
            root: "engine/core/src/json",
            targetGroup: "json",
          },
          {
            name: "contracts",
            root: "engine/core/src/contracts",
            targetGroup: "contracts",
          },
        ],
      },
      {
        rank: 1,
        docGroups: ["authoring"],
        forbiddenPeers: [],
        groups: [
          {
            name: "authoring",
            root: "engine/core/src/internal/authoring",
            targetGroup: "authoring",
          },
        ],
      },
      {
        rank: 2,
        docGroups: ["providers", "run-store"],
        forbiddenPeers: [
          {
            from: "providers",
            to: "run-store",
          },
        ],
        groups: [
          {
            name: "manifests",
            root: "engine/core/src/internal/providers/manifests",
            targetGroup: "providers",
          },
          {
            name: "targeting",
            root: "engine/core/src/internal/providers/targeting",
            targetGroup: "providers",
          },
          {
            name: "cli-runtime",
            root: "engine/core/src/internal/providers/cli-runtime",
            targetGroup: "providers",
          },
          {
            name: "mcp-config",
            root: "engine/core/src/internal/providers/mcp-config",
            targetGroup: "providers",
          },
          {
            name: "run-store",
            root: "engine/core/src/internal/run-store",
            targetGroup: "run-store",
          },
        ],
      },
      {
        rank: 3,
        docGroups: ["execution", "evidence"],
        forbiddenPeers: [
          {
            from: "execution",
            to: "evidence",
          },
        ],
        groups: [
          {
            name: "execution",
            root: "engine/core/src/internal/execution",
            targetGroup: "execution",
          },
          {
            name: "evidence",
            root: "engine/core/src/internal/evidence",
            targetGroup: "evidence",
          },
        ],
      },
    ],
    unrankedGroups: [
      {
        name: "deprecations",
        root: "engine/core/src/deprecations",
        targetGroup: "deprecations",
        allowedImportRanks: [0],
      },
    ],
    typeOnlyFamilies: [
      "engine/core/src/contracts/agents",
      "engine/core/src/contracts/events",
      "engine/core/src/contracts/process",
      "engine/core/src/contracts/run-context",
      "engine/core/src/contracts/run-state",
      "engine/core/src/contracts/shapes",
    ],
    contractFamilyRoots: [],
    concepts: [
      {
        concept: "wait identity and event keys",
        ownerPath: "engine/core/src/internal/run-store/events/wait-events.ts",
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
        ownerPath: "engine/core/src/internal/execution/continuation/run-continuation/wait/wait.ts",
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
        ownerPath: "engine/core/src/internal/run-store/summaries/latest-unresolved-failure.ts",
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
        ownerPath: "engine/core/src/internal/run-store/summaries/classify-run-state.ts",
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
        ownerPath: "engine/core/src/internal/run-store/run-state/run-state.ts",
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
        ownerPath: "engine/core/src/internal/execution/agents/agent-process/spawn-outcome.ts",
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
        ownerPath: "engine/core/src/contracts/agents/provider-manifest.types.ts",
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
        ownerPath: "mountain/sub-agents/src/workflows.ts",
        symbols: ["workflows"],
        status: "aligned",
        note: "Routing is declared per package: the pilot owner is this manifest, and `mountain/flows/src/workflows.ts` mirrors it. Each colocated `workflow-routing.test.ts` proves it three ways (AST step-id inventory, registration coverage, stubbed dry runs), so the route is declared data rather than step.ts do() bodies plus trailstep.workflows. The two pairs below are the route's carrier types: the authored node and its runtime-erased view, and the root-array scheduler's option bag beside one branch's.",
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
        ownerPath: "engine/core/src/internal/execution/policy/execution-policy.ts",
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
    ],
    facts: [
      {
        name: "run events",
        artifact: "events.jsonl",
        writers: ["engine/core/src/internal/run-store/artifacts/event-log.ts"],
        readers: [
          "engine/core/src/internal/run-store/artifacts/event-log.ts",
          "engine/core/src/internal/run-store/summaries/run-summaries.ts",
        ],
      },
      {
        name: "branch run state",
        artifact: "branches/<id>.state.json",
        writers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
        readers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
      },
      {
        name: "run lock",
        artifact: "run.lock",
        writers: ["engine/core/src/internal/run-store/run-lock/run-lock.ts"],
        readers: [
          "engine/core/src/internal/run-store/run-lock/run-lock.ts",
          "engine/core/src/internal/run-store/summaries/classify-run-state.ts",
        ],
      },
      {
        name: "run state",
        artifact: "state.json",
        writers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
        readers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
      },
      {
        name: "global state",
        artifact: "global-state.json",
        writers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
        readers: ["engine/core/src/internal/run-store/artifacts/json-store.ts"],
      },
      {
        name: "step output",
        artifact: "steps/<NNNN>/output.json",
        writers: ["engine/core/src/internal/run-store/artifacts/step-artifacts.ts"],
        readers: [
          "engine/core/src/internal/execution/agents/step-agent-output/read-working-agent-output.ts",
          "engine/core/src/internal/execution/interactive-session/interactive-session-protocol.ts",
        ],
      },
      {
        name: "prompt record",
        artifact: "steps/<NNNN>/prompt.md",
        writers: ["engine/core/src/internal/run-store/artifacts/step-artifacts.ts"],
        readers: [
          "engine/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-args.ts",
          "engine/core/src/internal/execution/agents/working-agent/targets/custom-provider/build-working-agent-args.ts",
          "engine/core/src/internal/execution/agents/agent-process/interactive-agent/run-interactive-agent-command.ts",
          "engine/core/src/internal/execution/agents/agent-process/interactive-agent/launch-interactive-agent-target.ts",
        ],
      },
      {
        name: "wait answer",
        artifact: "steps/<NNNN>/waits/<id>/answer.json",
        writers: ["engine/core/src/internal/run-store/artifacts/wait-artifacts.ts"],
        readers: [
          "engine/core/src/internal/execution/continuation/run-continuation/wait/phase.ts",
          "engine/core/src/internal/run-store/run-state/wait-answer.ts",
          "engine/core/src/internal/run-store/events/wait-events.ts",
        ],
      },
      {
        name: "step attempts log",
        artifact: "attempts.json",
        writers: [
          "engine/core/src/internal/execution/agents/working-agent/attempts/attempt-log.ts",
        ],
        readers: [
          "engine/core/src/internal/execution/agents/working-agent/attempts/attempt-log.ts",
        ],
      },
      {
        name: "step usage record",
        artifact: "usage.json",
        writers: [
          "engine/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-spawn.ts",
        ],
        readers: [
          "engine/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-spawn.ts",
        ],
      },
      {
        name: "interactive session protocol",
        artifact: "interactive.json",
        writers: [
          "engine/core/src/internal/execution/agents/agent-process/interactive-agent/run-interactive-agent-command.ts",
        ],
        readers: [
          "engine/core/src/internal/execution/interactive-session/interactive-session-protocol.ts",
          "engine/core/src/internal/execution/resume/reattach-in-progress-step/reattach-in-progress-step.ts",
        ],
      },
      {
        name: "wait request",
        artifact: "request.json",
        writers: ["engine/core/src/internal/run-store/artifacts/wait-artifacts.ts"],
        readers: [
          "engine/core/src/internal/run-store/artifacts/wait-artifacts.ts",
          "engine/core/src/internal/execution/resume/replay-to-waiting-step/replay-to-waiting-step.ts",
        ],
      },
      {
        name: "cancellation marker",
        artifact: "cancel.json",
        writers: ["engine/core/src/internal/execution/cancellation/cancellation.ts"],
        readers: ["engine/core/src/internal/execution/cancellation/cancellation.ts"],
      },
      {
        name: "storage pin",
        artifact: ".trailstep-pin.json",
        writers: ["engine/core/src/internal/run-store/lifecycle/storage/pin.ts"],
        readers: [
          "engine/core/src/internal/run-store/lifecycle/storage/pin.ts",
          "engine/core/src/internal/run-store/artifacts/paths.ts",
        ],
      },
      {
        name: "archive manifest",
        artifact: "<runId>.manifest.json",
        writers: ["engine/core/src/internal/run-store/lifecycle/storage/archive.ts"],
        readers: [
          "engine/core/src/internal/evidence/archive/archive.ts",
          "engine/core/src/internal/run-store/summaries/run-summaries.ts",
          "engine/core/src/internal/run-store/artifacts/paths.ts",
        ],
      },
      {
        name: "storage lifecycle state",
        artifact: ".storage-lifecycle.json",
        writers: ["engine/core/src/internal/run-store/lifecycle/state.ts"],
        readers: ["engine/core/src/internal/run-store/lifecycle/state.ts"],
      },
      {
        name: "storage lifecycle lock",
        artifact: ".storage-lifecycle.lock",
        writers: ["engine/core/src/internal/run-store/lifecycle/state.ts"],
        readers: ["engine/core/src/internal/run-store/lifecycle/state.ts"],
      },
      {
        name: "session record",
        artifact: "session.json",
        writers: ["engine/core/src/internal/run-store/artifacts/project-state-store.ts"],
        readers: ["engine/core/src/internal/run-store/lifecycle/cleanup/sessions.ts"],
      },
      {
        name: "watch cursor record",
        artifact: "<runKey>.json",
        writers: ["engine/core/src/internal/run-store/artifacts/project-state-store.ts"],
        readers: [
          "engine/core/src/internal/run-store/artifacts/project-state-store.ts",
          "engine/core/src/internal/run-store/lifecycle/cleanup/mcp.ts",
        ],
      },
    ],
    ruleHomes: [
      {
        rule: "path-resolution",
        home: "engine/core/src/internal/run-store/artifacts/paths.ts",
        symbols: ["runStatePath", "branchStatePath", "defaultRunsRoot"],
      },
      {
        rule: "config-write",
        home: "engine/cli/src/internal/project/config/transaction.ts",
        symbols: ["mutateConfigScopes", "mutateConfigScope"],
        allowOutsideTree: true,
      },
      {
        rule: "terminal-state",
        home: "engine/core/src/internal/run-store/events/lifecycle-cycle.ts",
        symbols: ["isLifecycleReopenEvent", "selectCurrentLifecycleCycle"],
      },
      {
        rule: "attempt-accounting",
        home: "engine/core/src/internal/run-store/run-state/attempts.ts",
        symbols: ["attemptBudget"],
      },
      {
        rule: "schema-version",
        home: "engine/core/src/contracts/run-state/run-state.types.ts",
        symbols: ["RUN_STATE_SCHEMA_VERSION"],
      },
      {
        rule: "run-identity",
        home: "engine/core/src/internal/run-store/run-identifier.ts",
        symbols: ["validateRunIdentifier"],
      },
    ],
    folderLexicon: {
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
            "storage",
            "cleanup",
          ],
          note: "Band and store nouns: the run directory, its artifacts and lifecycle, its storage primitives and cleanup, the rank-2/3 bands, and the rank-0 contract surface.",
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
    },
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    dispatchers: [],
    docUri: null,
  },
  {
    id: "arch",
    layer: "checker",
    root: "mountain/arch",
    tsconfig: "mountain/arch/tsconfig.json",
    include: ["src/**/*.ts"],
    gate: "block",
    ranks: [],
    unrankedGroups: [
      {
        name: "src",
        root: "mountain/arch/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    concepts: [
      {
        concept: "diagnostic position",
        ownerPath: "mountain/arch/src/arch/engine/graph/graph-types.ts",
        symbols: ["ParseError"],
        status: "aligned",
        note: "ParseError and DiagnosticOrigin both carry the position triple but different roles.",
        distinctFrom: [
          {
            types: ["DiagnosticOrigin", "ParseError"],
            reason:
              "the shared members are the generic position triple; ParseError adds the parser message while DiagnosticOrigin is the rule-origin pointer",
          },
        ],
      },
    ],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    dispatchers: [],
    docUri: null,
  },
  {
    id: "authoring",
    layer: "surfaces",
    root: "engine/authoring",
    tsconfig: "engine/authoring/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/authoring/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "cli",
    layer: "products",
    root: "engine/cli",
    tsconfig: "engine/cli/tsconfig.json",
    include: ["test/**/*.ts"],
    gate: "block",
    ranks: [
      {
        rank: 0,
        docGroups: ["contract"],
        forbiddenPeers: [],
        groups: [
          {
            name: "command-contract",
            root: "engine/cli/src/internal/command-contract",
            targetGroup: "contract",
          },
          {
            name: "workflow-vocabulary",
            root: "engine/cli/src/internal/workflow-vocabulary",
            targetGroup: "contract",
          },
        ],
      },
      {
        rank: 1,
        docGroups: ["project"],
        forbiddenPeers: [],
        groups: [
          {
            name: "project",
            root: "engine/cli/src/internal/project",
            targetGroup: "project",
          },
        ],
      },
      {
        rank: 2,
        docGroups: ["packages"],
        forbiddenPeers: [],
        groups: [
          {
            name: "packages",
            root: "engine/cli/src/internal/packages",
            targetGroup: "packages",
          },
        ],
      },
      {
        rank: 3,
        docGroups: ["workflows"],
        forbiddenPeers: [],
        groups: [
          {
            name: "workflows",
            root: "engine/cli/src/internal/workflows",
            targetGroup: "workflows",
          },
        ],
      },
      {
        rank: 4,
        docGroups: ["agents"],
        forbiddenPeers: [],
        groups: [
          {
            name: "agents",
            root: "engine/cli/src/internal/agents",
            targetGroup: "agents",
          },
        ],
      },
      {
        rank: 5,
        docGroups: ["notices"],
        forbiddenPeers: [],
        groups: [
          {
            name: "notices",
            root: "engine/cli/src/internal/notices",
            targetGroup: "notices",
          },
        ],
      },
      {
        rank: 6,
        docGroups: ["commands"],
        forbiddenPeers: [],
        groups: [
          {
            name: "run-lifecycle",
            root: "engine/cli/src/internal/commands/run-lifecycle",
            targetGroup: "commands",
          },
          {
            name: "run-control",
            root: "engine/cli/src/internal/commands/run-control",
            targetGroup: "commands",
          },
          {
            name: "workflow-library",
            root: "engine/cli/src/internal/commands/workflow-library",
            targetGroup: "commands",
          },
          {
            name: "project-maintenance",
            root: "engine/cli/src/internal/commands/project-maintenance",
            targetGroup: "commands",
          },
          {
            name: "integrations",
            root: "engine/cli/src/internal/commands/integrations",
            targetGroup: "commands",
          },
        ],
      },
      {
        rank: 7,
        docGroups: ["registry"],
        forbiddenPeers: [],
        groups: [
          {
            name: "registry",
            root: "engine/cli/src/internal/commands/registry",
            targetGroup: "registry",
          },
        ],
      },
    ],
    unrankedGroups: [
      {
        name: "input",
        root: "engine/cli/src/internal/commands/input",
        targetGroup: "command-contract",
        allowedImportRanks: [],
      },
      {
        name: "observe",
        root: "engine/cli/src/internal/commands/observe",
        targetGroup: "command-contract",
        allowedImportRanks: [0],
      },
      {
        name: "test-support",
        root: "engine/cli/src/test-support",
        targetGroup: "command-contract",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    concepts: [
      {
        concept: "command invocation seams",
        ownerPath: "engine/cli/src/invocation/invocation.types.ts",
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
    ],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    dispatchers: [],
    docUri: null,
  },
  {
    id: "flows",
    layer: "mountain",
    root: "mountain/flows",
    tsconfig: "mountain/flows/tsconfig.json",
    include: ["test/**/*.ts"],
    gate: "block",
    ranks: [
      {
        rank: 0,
        docGroups: ["shared"],
        forbiddenPeers: [],
        groups: [
          {
            name: "shared",
            root: "mountain/flows/src/shared",
            targetGroup: "shared",
          },
        ],
      },
      {
        rank: 1,
        docGroups: ["story-loop"],
        forbiddenPeers: [],
        groups: [
          {
            name: "story",
            root: "mountain/flows/src/feature-implementation/steps/story",
            targetGroup: "story-loop",
          },
          {
            name: "review",
            root: "mountain/flows/src/feature-implementation/steps/review",
            targetGroup: "story-loop",
          },
        ],
      },
      {
        rank: 2,
        docGroups: ["strategy"],
        forbiddenPeers: [],
        groups: [
          {
            name: "strategy",
            root: "mountain/flows/src/feature-implementation/steps/strategy",
            targetGroup: "strategy",
          },
        ],
      },
      {
        rank: 3,
        docGroups: ["bootstrap"],
        forbiddenPeers: [],
        groups: [
          {
            name: "bootstrap",
            root: "mountain/flows/src/feature-implementation/steps/bootstrap",
            targetGroup: "bootstrap",
          },
        ],
      },
      {
        rank: 4,
        docGroups: ["systems"],
        forbiddenPeers: [],
        groups: [
          {
            name: "architecture-charter",
            root: "mountain/flows/src/architecture-charter",
            targetGroup: "systems",
          },
          {
            name: "grill-it-away",
            root: "mountain/flows/src/grill-it-away",
            targetGroup: "systems",
          },
          {
            name: "orchestrator",
            root: "mountain/flows/src/orchestrator",
            targetGroup: "systems",
          },
          {
            name: "take-it-away",
            root: "mountain/flows/src/take-it-away",
            targetGroup: "systems",
          },
        ],
      },
    ],
    adapters: [
      {
        id: "markdown-raw",
        extension: ".md",
        query: "?raw",
        role: "asset",
      },
    ],
    dispatchers: [
      "mountain/flows/src/feature-implementation/steps/story/story-router",
      "mountain/flows/src/feature-implementation/steps/strategy/planning-checkpoint",
    ],
    unrankedGroups: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    concepts: [
      {
        concept: "architecture charter proposal artifacts",
        ownerPath: "mountain/flows/src/architecture-charter/shared/schemas.ts",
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
        ownerPath: "mountain/flows/src/feature-implementation/shared/step-io.types.ts",
        symbols: ["ImplementGreenOutput", "WriteRedTestsOutput", "ExploreStoryOutput"],
        status: "aligned",
        note: "The planner, the reviewer, the failed-review router and the slicer each carry the feature doc and the architecture rulings; the declared pairs record the document that makes each input that step's own.",
        distinctFrom: [
          {
            types: [
              "CreateOrImproveImplementationStrategyInput",
              "ReviewImplementationStrategyInput",
            ],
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
    ],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    exclude: [],
    sourceExtensions: null,
    docUri: null,
  },
  {
    id: "dashboard",
    layer: "products",
    root: "engine/dashboard",
    tsconfig: "engine/dashboard/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/dashboard/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    adapters: [
      {
        id: "svelte",
        extension: ".svelte",
        role: "component",
        parser: "script-block",
      },
    ],
    include: ["test/**/*.ts"],
    exclude: [],
    sourceExtensions: null,
    docUri: null,
  },
  {
    id: "mcp",
    layer: "transport",
    root: "engine/mcp",
    tsconfig: "engine/mcp/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/mcp/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    concepts: [
      {
        concept: "MCP tool definition",
        ownerPath: "engine/mcp/src/server.ts",
        symbols: ["McpToolDefinition", "tools"],
        status: "aligned",
        note: "Every listed tool is one of the fixed six static tools: a name, description and JSON input/output schema.",
        distinctFrom: [],
      },
    ],
    include: ["test/**/*.ts"],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "provider-claude",
    layer: "surfaces",
    root: "engine/provider-claude",
    tsconfig: "engine/provider-claude/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/provider-claude/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "provider-codex",
    layer: "surfaces",
    root: "engine/provider-codex",
    tsconfig: "engine/provider-codex/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/provider-codex/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "provider-gemini",
    layer: "surfaces",
    root: "engine/provider-gemini",
    tsconfig: "engine/provider-gemini/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/provider-gemini/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "provider-pi",
    layer: "surfaces",
    root: "engine/provider-pi",
    tsconfig: "engine/provider-pi/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/provider-pi/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "sub-agents",
    layer: "mountain",
    root: "mountain/sub-agents",
    tsconfig: "mountain/sub-agents/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "mountain/sub-agents/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    concepts: [
      {
        concept: "delegate input contract",
        ownerPath: "mountain/sub-agents/src/delegate/schema.ts",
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
    ],
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "trailtest",
    layer: "surfaces",
    root: "engine/trailtest",
    tsconfig: "engine/trailtest/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "engine/trailtest/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "create-flows",
    layer: "legacy",
    root: "mountain/create-flows",
    tsconfig: "mountain/create-flows/tsconfig.json",
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "mountain/create-flows/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    include: [],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "policy",
    layer: "checker-policy",
    root: "mountain/policy",
    tsconfig: "mountain/policy/tsconfig.json",
    include: ["src/**/*.ts"],
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "mountain/policy/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    concepts: [
      {
        concept: "expiring declaration",
        ownerPath: "mountain/policy/src/schema/manifest-types.ts",
        symbols: ["FolderNameDeclaration"],
        status: "aligned",
        note: "Folder and test-quality exceptions share the expiring exception vocabulary but license different things.",
        distinctFrom: [
          {
            types: ["FolderNameDeclaration", "TestQualityDeclaration"],
            reason:
              "FolderNameDeclaration licenses a folder basename while TestQualityDeclaration licenses one file and one closed check; merging would widen a folder licence to a test finding.",
          },
        ],
      },
    ],
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
  {
    id: "trailstep-policy",
    layer: "policy",
    root: "mountain/trailstep-policy",
    tsconfig: "mountain/trailstep-policy/tsconfig.json",
    include: ["src/**/*.ts"],
    gate: "block",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: "mountain/trailstep-policy/src",
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: {
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: {
        threshold: 0.7,
        minimumMembers: 3,
      },
    },
    exclude: [],
    sourceExtensions: null,
    adapters: [],
    docUri: null,
  },
];

/** The effective body `treeManifest()` sees: absent optionals materialized. */
function effectiveBody(tree: ArchTree): PinnedTreeBody {
  // The spread is deliberate. Every own field — including one a later slice
  // adds to `ArchTree` — reaches the comparison, so naming a new field in
  // `PINNED_TREE_FIELDS` without pinning its value fails the body assertion
  // instead of being dropped by a field-by-field clone.
  return {
    ...tree,
    // `tsconfig` stays a declared-optional field in `ArchTree`, but the pin's
    // body type materializes it so the key is always compared.
    tsconfig: tree.tsconfig,
    include: tree.include ?? [],
    exclude: tree.exclude ?? [],
    sourceExtensions: tree.sourceExtensions ?? null,
    adapters: tree.adapters ?? [],
    dispatchers: tree.dispatchers ?? [],
    docUri: tree.docUri ?? null,
  };
}

/**
 * The union of every tree's own field names, with the optional lists the pin
 * materializes made explicit (`exclude` is declared by no tree today). The
 * spread is deliberate: a future `ArchTree` field that a tree populates flows
 * into this union and fails the key-coverage assertion until the pin names it.
 * A field `undefined` on every tree is not policy and drops out.
 */
function observedTreeFields(trees: readonly ArchTree[]): string[] {
  const names = new Set<string>();
  for (const tree of trees) {
    const normalized: Record<string, unknown> = {
      ...tree,
      include: tree.include ?? [],
      exclude: tree.exclude ?? [],
      adapters: tree.adapters ?? [],
      dispatchers: tree.dispatchers ?? [],
      sourceExtensions: tree.sourceExtensions ?? null,
      docUri: tree.docUri ?? null,
    };
    for (const [name, value] of Object.entries(normalized)) {
      if (value !== undefined) {
        names.add(name);
      }
    }
  }
  return [...names].sort();
}

/**
 * Every non-source surface the checker records instead of silently skipping,
 * reason strings included: widening a path and softening a reason are both
 * scope changes, and only the full content makes either visible in review.
 * `manifest-validation.test.ts` pins the paths; this table pins the content.
 */
// DRAIN3 D6 (test infra): the root vitest.config.ts became shared
// vitest.shared.ts and every package gained a vitest.config.ts, so the
// toolchain exclusions grow 10 -> 17 entries.
const PINNED_SOURCE_OUT_OF_SCOPE = [
  {
    path: "scripts/**",
    reason:
      "Pre-install entry points run before `pnpm install`; `node:` imports only, not package source.",
  },
  {
    path: "vitest.shared.ts",
    reason:
      "Shared test-runner base config imported by every package; toolchain, not analyzed source.",
  },
  {
    path: "engine/core/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/authoring/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/cli/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/flows/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/create-flows/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/dashboard/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/mcp/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/provider-claude/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/provider-codex/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/provider-gemini/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/provider-pi/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/sub-agents/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "engine/trailtest/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/arch/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/policy/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/trailstep-policy/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "mountain/arch/launch.mjs",
    reason:
      "Node launcher shim for the committed TS loader; a `.mjs` script, outside the source extensions.",
  },
  {
    path: "mountain/arch/typescript-loader.mjs",
    reason: "Node module-resolution hook; a `.mjs` script, outside the source extensions.",
  },
  {
    path: "mountain/trailstep-policy/launch.mjs",
    reason:
      "Node launcher shim for the TrailStep policy pack; a `.mjs` script, outside the source extensions.",
  },
];

const PINNED_RULE_SEVERITY = {
  G1: "strict",
  G2: "strict",
  G3: "report",
  G4: "strict",
  G5: "strict",
  G6: "report",
  G8: "strict",
  G9: "strict",
  "S-3": "review",
  "S-5": "strict",
  "S-6": "strict",
  "S-9": "strict",
  "V-4": "strict",
  "V-6": "strict",
  "V-6b": "strict",
  "N-1": "strict",
  "N-3": "strict",
  "N-4": "strict",
  "N-5": "strict",
  "M-2": "review",
  "M-6": "strict",
  "M-7": "review",
  "T-1": "strict",
  "T-2": "strict",
  "T-3": "strict",
  "R-package-exports": "strict",
  "R-package-tsconfig": "strict",
  "R-preinstall-scripts": "strict",
  "R-turbo-cache-inputs": "strict",
  "R-lint-entrypoint": "strict",
};

const PINNED_BUDGETS = {
  folderWidth: { owner: { gate: 8 }, bandRoot: { gate: 12 } },
  fileLines: {
    limit: 600,
    owner: "biome",
    rule: "style/noExcessiveLinesPerFile",
  },
} as const;

const PINNED_DEMOTION_PROTOCOL = {
  minimumNoiseCount: 10,
  requiresReviewedCommit: true,
  requiresScorecardTelemetry: true,
  reviewedOn: "2026-12-20",
};

describe("policy content pin", () => {
  it("pins every tree body in registry order", () => {
    const measured = manifest.trees.map(effectiveBody);
    expect(measured.map((tree) => tree.id)).toEqual(PINNED_TREES.map((tree) => tree.id));
    for (const [index, pinned] of PINNED_TREES.entries()) {
      // The message names the tree; `toEqual`'s diff names the field path, so
      // a gate, rank, extension or doc override edit fails visibly.
      expect(measured[index], `tree "${pinned.id}" body`).toEqual(pinned);
    }
  });

  it("pins the shared doc URI", () => {
    expect(manifest.docUri).toBe(PINNED_DOC_URI);
  });

  it("keeps the top-level manifest body equal to the core tree body", () => {
    const core = manifest.trees.find((tree) => tree.id === "core");
    expect(core).toBeDefined();
    if (core === undefined) return;
    expect({
      ranks: manifest.ranks,
      unrankedGroups: manifest.unrankedGroups,
      dispatchers: manifest.dispatchers ?? [],
      typeOnlyFamilies: manifest.typeOnlyFamilies,
      contractFamilyRoots: manifest.contractFamilyRoots,
      concepts: manifest.concepts,
      facts: manifest.facts,
      ruleHomes: manifest.ruleHomes,
      folderLexicon: manifest.folderLexicon,
      conventions: manifest.conventions,
      docUri: manifest.docUri,
    }).toEqual({
      ranks: core.ranks,
      unrankedGroups: core.unrankedGroups,
      dispatchers: core.dispatchers ?? [],
      typeOnlyFamilies: core.typeOnlyFamilies,
      contractFamilyRoots: core.contractFamilyRoots,
      concepts: core.concepts ?? [],
      facts: core.facts ?? [],
      ruleHomes: core.ruleHomes ?? [],
      folderLexicon: core.folderLexicon,
      conventions: core.conventions,
      docUri: core.docUri ?? manifest.docUri,
    });
  });

  it("pins the whole tree-body field set", () => {
    // The literal list is the pin; the union is the observation. A future
    // `ArchTree` field that any tree populates appears in the union and fails
    // here until the body table and PINNED_TREE_FIELDS name it.
    expect(observedTreeFields(manifest.trees)).toEqual([...PINNED_TREE_FIELDS].sort());
  });

  it("fails a populated field the pin does not cover by name or value (PF10-A1)", () => {
    // Simulates the field a later slice adds to `ArchTree` and populates. The
    // same edit that adds the field would add its name to `PINNED_TREE_FIELDS`;
    // that name coverage alone must not be enough.
    const futureField = "futurePolicy";
    const syntheticTree = {
      ...PINNED_TREES[0],
      [futureField]: "unreviewed",
    } as unknown as ArchTree;

    // (b) The populated name is observed, so leaving it out of the list fails
    // the field-coverage assertion.
    const observed = observedTreeFields([syntheticTree]);
    expect(observed).toContain(futureField);
    expect(observed).not.toEqual([...PINNED_TREE_FIELDS].sort());

    // (a) Naming it is not enough: the body comparison carries every populated
    // value, so the unpinned value fails. A field-by-field clone dropped the
    // extra field and left this green, which was the PF10-A1 gap.
    expect(observed).toEqual([...PINNED_TREE_FIELDS, futureField].sort());
    expect(effectiveBody(syntheticTree)).not.toEqual(PINNED_TREES[0]);
  });

  it("applies only the pinned effective source extensions", () => {
    // The body pin keeps `sourceExtensions` as the *declared* value (`null`
    // today), so a future default change is visible here: the production
    // helper falls back to the real default, while the expected side falls
    // back to the literal set.
    const measured = manifest.trees.map((tree) => ({
      id: tree.id,
      sourceExtensions: treeSourceExtensions(tree),
    }));
    const expected = PINNED_TREES.map((tree) => ({
      id: tree.id,
      sourceExtensions: tree.sourceExtensions ?? PINNED_DEFAULT_SOURCE_EXTENSIONS,
    }));
    expect(measured).toEqual(expected);
  });

  it("pins the coverage exemptions", () => {
    // Deliberately empty: every workspace package is a tree today. The deferral
    // mechanism and its S3-only validation stay (a fixture test still exercises
    // them), but a new package without a tree must fail the coverage guard; an
    // exemption added here would be that silence, so this pin makes it visible.
    expect(manifest.coverageExemptions).toEqual([]);
    // The per-rule path exemption list is the other "documented exception"
    // mechanism, and it is empty at green for the same reason.
    expect(manifest.exemptions).toEqual([]);
  });

  it("pins every sourceOutOfScope entry, reasons included", () => {
    expect(manifest.sourceOutOfScope.map((entry) => entry.path)).toEqual(
      PINNED_SOURCE_OUT_OF_SCOPE.map((entry) => entry.path),
    );
    for (const [index, pinned] of PINNED_SOURCE_OUT_OF_SCOPE.entries()) {
      expect(manifest.sourceOutOfScope[index], `sourceOutOfScope "${pinned.path}"`).toEqual(pinned);
    }
  });

  it("pins the folder and file budgets", () => {
    expect(manifest.budgets).toEqual(PINNED_BUDGETS);
  });

  it("pins the rule order and every rule's severity", () => {
    expect(manifest.ruleOrder).toEqual(Object.keys(PINNED_RULE_SEVERITY));
    const measured = Object.fromEntries(
      manifest.ruleOrder.map((ruleId) => [ruleId, manifest.rules[ruleId]?.severity]),
    );
    expect(measured).toEqual(PINNED_RULE_SEVERITY);
    expect(Object.hasOwn(manifest.rules, "G7")).toBe(false);
  });

  it("pins the T-3 allowlist: the 13 reviewed T-3c exemptions and review date", () => {
    // The structural exemptions live in the rule; the declared table is only for
    // a measured false positive, so an entry here is a reviewed decision. The
    // thirteen entries are T-3c (no production import edge) exemptions for tests
    // whose subject is repository content, a subprocess, a component, or test
    // support; every one carries the same tracking finding and expiry.
    expect(manifest.testQuality.reviewedOn).toBe("2026-12-14");
    expect(manifest.testQuality.declarations).toEqual([
      {
        path: "mountain/arch/src/arch/engine/portability.test.ts",
        check: "test-no-production-call",
        reason:
          "scans engine source files for repository strings; the subject is repository content, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/cli/src/internal/agents/trailstep-skill/trailstep-skill.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts packaged SKILL.md content; the subject is generated documentation, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/cli/src/internal/commands/integrations/mcp/command.test.ts",
        check: "test-no-production-call",
        reason:
          "drives the production CLI main through a subprocess wrapper, so the graph cannot see the runtime edge",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/cli/src/internal/packages/providers/provider-authoring-skill.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts provider skill documentation content; the subject is repository docs, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/cli/src/internal/packages/providers/provider-docs-links.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts README documentation links; the subject is repository docs, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/flows/src/architecture-charter/steps/inventory/script.test.ts",
        check: "test-no-production-call",
        reason:
          "executes scripts/arch-inventory.ts as a subprocess; the script is outside the analyzed tree",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/flows/src/feature-implementation/shared/story/story-contract.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts prompt markdown content; the subject is prompt text, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/flows/src/public-positioning.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts package.json, README and export source text; the subject is package metadata, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/dashboard/src/App.test.ts",
        check: "test-no-production-call",
        reason: "asserts App.svelte source text; the component is not a production TS import edge",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "engine/dashboard/src/server/test-fixtures.test.ts",
        check: "test-no-production-call",
        reason:
          "exercises the dashboard test-fixtures helper; the subject is test support, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/sub-agents/src/public-positioning.test.ts",
        check: "test-no-production-call",
        reason:
          "asserts package.json, README and export source text; the subject is package metadata, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/arch/src/source-portability.test.ts",
        check: "test-no-production-call",
        reason:
          "scans generic checker package source for repository strings; the subject is repository content, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
      {
        path: "mountain/policy/src/source-portability.test.ts",
        check: "test-no-production-call",
        reason:
          "scans generic policy package source for repository strings; the subject is repository content, not a production import",
        finding: "OI-016",
        expires: "2027-12-31",
      },
    ]);
  });

  it("pins the demotion log and the demotion protocol", () => {
    expect(manifest.demotions).toEqual([]);
    expect(manifest.demotionProtocol).toEqual(PINNED_DEMOTION_PROTOCOL);
  });

  it("pins the conventions the rules read", () => {
    expect(manifest.conventions).toEqual(PINNED_CONVENTIONS);
  });
});
