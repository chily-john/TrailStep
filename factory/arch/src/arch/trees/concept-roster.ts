/**
 * The two naming rosters of the placement doctrine: the N-3 concept glossary
 * (one owning module per cross-cutting concept) and the N-4 folder lexicon
 * (which folder names a tree may use). The checker's own tree declares a third,
 * single-entry N-3 roster: not a placement, but the engine's declared type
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
      "handleCheckWaitPhase",
      "handleResumedWaitPhase",
      "handleWaitPhase",
      "HandleWaitResult",
      "ResumedWaitDetails",
      "WaitingWait",
    ],
    status: "aligned",
    note: "Owner today is the wait/ folder; wait.ts is its front door. The door re-exports its sibling implementations, and removing the barrel is a cleanup order, not a rule.",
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
      "TrackStateSignal",
      "ClassifyRunStateOptions",
      "RunStateClassification",
      "WatchRunState",
      "classifyRunState",
      "toWatchRunState",
      "PublicWatchRunState",
      "toPublicWatchRunState",
      "readTrackStateSignal",
    ],
    status: "aligned",
    note: "A legitimate run-store reader: CLI observe and MCP watch format this result; they must not re-derive terminal/wait/orphan semantics.",
  },
  {
    concept: "spawn outcome and termination",
    ownerPath: "packages/core/src/internal/execution/agents/agent-process/spawn-outcome.ts",
    symbols: ["spawnWorkingAgentProcess", "terminateChildProcessTree", "withBoundedSettlement"],
    status: "aligned",
    note: "PB5 corrected PA5's proposed target. Construct/consume check: `WorkingAgentProcessResult` is constructed only by the spawn primitive, but its runner is a rank-0 contract consumed by contracts/run-context (rank 0), so moving the declaration into execution would make a rank-0 module import rank 3 (G2) or force run-context to keep the private copy that was the defect. The shape therefore stays in contracts/process; the primitive and the termination it composes now have one home, the agent-process family, and one door (agent-process.ts). argv resolution stays in internal/providers/cli-runtime/process (rank 2) because it resolves a command, not an outcome, and the spawn site imports it downward.",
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
    note: "The serializable contract is rank 0. catalog/ProviderAdapter and catalog/ProviderSpec still describe overlapping provider capability shapes; the duplicate-shape check reports them where they intersect, and deleting them belongs to the fix pass.",
  },
  {
    concept: "workflow routing",
    ownerPath: "packages/sub-agents/src/workflows.ts",
    symbols: ["workflows"],
    status: "aligned",
    note: "Routing is declared per package: the pilot owner is this manifest, and `packages/create-flows/src/workflows.ts` mirrors it. Each colocated `workflow-routing.test.ts` proves it three ways (AST step-id inventory, registration coverage, stubbed dry runs), so the route is declared data rather than step.ts do() bodies plus trailstep.workflows.",
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The checker's own N-3 roster: one concept, four declared distinctions.
 *
 * The engine's graph shapes (`Engine*`) mirror the tree policy's shapes by
 * design, because the engine is deliberately neutral: nothing under
 * `engine/` may embed a project path, a package name, or a folder name, and
 * `portability.test.ts` enforces that. Articulating the policy types
 * structurally is exactly how the manifest reaches the engine without an
 * import, so the mirror is the contract, not a copy that drifted.
 *
 * RV2's triage scored the four pairs 1.00 and called them merges; merging
 * would point `engine/` at `trees/`, which is the one edge the neutrality
 * rule forbids. They are declared distinct here instead of hidden, and N-3
 * reports a declaration as stale the moment the pair stops existing or stops
 * overlapping — so the reason, not an allowlist, is what keeps them quiet.
 *
 * The tree's other reported pairs stay reported: `AdapterSpec` is a
 * hand-rolled subset inside `engine/graph` (a different fix), and the ranked
 * vs unranked cross-pairs (`EngineUnrankedGroup`/`RankGroup`,
 * `EngineRankGroup`/`UnrankedGroup`) are distinct concepts whose distinguishing
 * member is `allowedImportRanks` — not mirror duplicates.
 */
export const FACTORY_ARCH_CONCEPT_ROSTER = [
  {
    concept: "engine graph vocabulary",
    ownerPath: "factory/arch/src/arch/engine/graph/graph-types.ts",
    symbols: ["EngineLanguageAdapter", "EngineRank", "EngineRankGroup", "EngineUnrankedGroup"],
    status: "aligned",
    note: "Every repository-specific value arrives through EngineManifest; the tree policy's LanguageAdapter/RankLayer/RankGroup/UnrankedGroup satisfy these shapes structurally. The four mirrors are declared distinct below rather than merged.",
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
    ],
  },
] as const satisfies readonly ConceptEntry[];

/**
 * The N-4 folder lexicon for the core tree (placement-doctrine amendment §6's
 * naming metric, landed by PA6).
 *
 * A term licenses its folder basenames exactly; it never licenses a compound by
 * prefix (`spawn` does not license `spawn-outcome`). The seven concept terms
 * mirror §2's glossary, so the lexicon and the roster cannot describe different
 * vocabularies; `concept-roster.test.ts` pins that set equality.
 *
 * `workflow` is the one deliberate addition. §2's seventh concept is workflow
 * routing, `authoring/workflow` ships the name, and the capability list alone
 * could not name the concept — so the term is declared here with its why rather
 * than invented at the call site.
 *
 * The tree is only half covered: every folder this lexicon does not license is
 * a real N-4 report (the `--report` run groups them by parent), which is the
 * rename backlog the fix pass consumes. That gap is the point of a pilot, so no
 * per-folder declaration is used to hide one. `extraMechanismNames` extends
 * S-5's ban list with the two words that only make sense as a mechanism below a
 * concept folder; S-5 keeps its own list, and the validator keeps them disjoint.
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
        "policy",
        "failures",
        "provenance",
        "handoff",
        "invocation",
        "outcome",
        "initialization",
      ],
      note: "Flow nouns: the continuation/resume paths, cancellation, the interactive session, policy and failures, and the run-workflow decision seams (handoff, invocation, outcome, initialization).",
    },
    {
      concept: null,
      names: ["targeting", "agent-process", "working-agent", "built-in-steps", "sub-prompts"],
      note: "Agent nouns: targeting, the working agent and the process it manages, the built-in steps, and the sub-prompts the delegate lane composes.",
    },
  ],
  declarations: [],
  extraMechanismNames: ["shared", "types"],
} as const satisfies FolderLexicon;
