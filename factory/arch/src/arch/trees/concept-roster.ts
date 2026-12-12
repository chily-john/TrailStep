/**
 * The N-3 concept roster: one owning module per cross-cutting concept
 * (placement-doctrine amendment §1.1, §2, §3.3).
 *
 * This is manifest data, not a rule detail: N-3 checks that every entry
 * resolves to a module that exports its listed symbols, and the generated
 * skill's "where things live" map is derived from the same table. `ownerPath`
 * is the module that declares the concept TODAY, so the check can run before
 * the glossary placements land. Status is honest: a placement is `needs-move`
 * only when the move is direction-legal, and `unowned` when no module owns the
 * concept yet.
 *
 * The roster lives with the tree bodies because it is per-tree policy: only the
 * tree that owns a concept declares it, and `treeManifest()` hands a rule just
 * that tree's entries.
 */

import type { ConceptEntry } from "./tree-types.js";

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
    ownerPath: null,
    symbols: [],
    status: "unowned",
    note: "No owner module exists yet: routing is step.ts do() bodies plus trailstep.workflows. The glossary's post-fix owner is a per-package `workflows` manifest (R-1), so there is no module target to name.",
  },
] as const satisfies readonly ConceptEntry[];
