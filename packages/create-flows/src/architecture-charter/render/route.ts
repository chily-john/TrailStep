import { type ContinuationResult, fail } from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import type { DraftStepInput } from "../draft/step.js";
import { unresolvedBlockingQuestions } from "../shared/proposal.js";
import type { ArchitectureRevisionResult } from "../shared/schemas.js";
import { loadLatestDiscovery } from "../shared/state.js";

export const MAX_DISCOVERY_FOLLOW_UPS = 2;

export interface RenderRouteInput extends Record<string, unknown> {
  readonly revision: ArchitectureRevisionResult;
  readonly draftInput: DraftStepInput;
  readonly nextFollowUp: (input: DiscoveryStepInput) => ContinuationResult;
}

/**
 * Routes a rendered proposal whose revision result requested user input. The
 * structured `blockingQuestionIds` edge was already validated before
 * rendering; this function enforces the run-level follow-up budget and batches
 * every unresolved blocking question into one interactive invocation.
 */
export async function routeAfterRender(input: RenderRouteInput): Promise<ContinuationResult> {
  if (!input.revision.needsUserInput) {
    return fail({
      code: "architecture_charter_revision_routing_invalid",
      message:
        "Cannot launch a discovery follow-up because the revision result did not request user input.",
      details: { blockingQuestionIds: input.revision.blockingQuestionIds },
    });
  }

  const followUpNumber = input.draftInput.nextFollowUpNumber;
  if (followUpNumber > MAX_DISCOVERY_FOLLOW_UPS) {
    return fail({
      code: "architecture_charter_discovery_followups_exhausted",
      message: `Discovery follow-up budget exhausted after ${MAX_DISCOVERY_FOLLOW_UPS} launches; the limit is ${MAX_DISCOVERY_FOLLOW_UPS}.`,
      details: {
        discoveryFollowUps: MAX_DISCOVERY_FOLLOW_UPS,
        maxDiscoveryFollowUps: MAX_DISCOVERY_FOLLOW_UPS,
        blockingQuestionIds: input.revision.blockingQuestionIds,
      },
    });
  }

  const blockingQuestions = unresolvedBlockingQuestions(input.revision.proposal);

  if (blockingQuestions.length === 0) {
    return fail({
      code: "architecture_charter_revision_routing_invalid",
      message:
        "Cannot launch discovery follow-up because the proposal contains no unresolved blocking questions.",
      details: {
        blockingQuestionIds: input.revision.blockingQuestionIds,
      },
    });
  }

  const discovery = await loadLatestDiscovery();
  if (!discovery) {
    // Discovery evidence is recorded before any draft can render, so a missing
    // record means the run state itself is corrupt. This is an internal
    // invariant failure, not an architecture-charter contract code.
    throw new Error(
      "Cannot launch a discovery follow-up because no complete discovery evidence is available in run state.",
    );
  }

  return input.nextFollowUp({
    mode: input.draftInput.mode,
    projectName: input.draftInput.projectName,
    context: input.draftInput.context,
    priorTranscript: discovery.transcript,
    priorObservations: discovery.observations,
    priorOpenQuestions: discovery.openQuestions,
    latestReview: input.draftInput.latestReview,
    blockingQuestions,
    followUpNumber,
    nextFollowUpNumber: followUpNumber + 1,
    idLedger: input.draftInput.idLedger,
    resolvedBlockingIds: input.draftInput.resolvedBlockingIds,
    reviewCycle: input.draftInput.reviewCycle,
    previousProposal: input.revision.proposal,
    inventory: input.draftInput.inventory,
    inventoryRef: input.draftInput.inventoryRef,
    inventorySource: input.draftInput.inventorySource,
    inventoryDocument: input.draftInput.inventoryDocument,
    coverage: input.draftInput.coverage,
    coverageDocument: input.draftInput.coverageDocument,
    recon: input.draftInput.recon,
    reconDocument: input.draftInput.reconDocument,
    researchResolutions: input.draftInput.researchResolutions,
    compiledResearch: input.draftInput.compiledResearch,
    discoveryDecision: input.draftInput.discoveryDecision,
    confirmedInferences: input.draftInput.confirmedInferences,
  });
}
