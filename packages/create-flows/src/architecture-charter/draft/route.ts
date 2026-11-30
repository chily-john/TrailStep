import { type ContinuationResult, fail } from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import { unresolvedBlockingQuestions } from "../shared/proposal.js";
import type { ArchitectureRevisionResult } from "../shared/schemas.js";
import {
  loadDiscoveryFollowUps,
  loadLatestDiscovery,
  setPendingFollowUpBlockingIds,
} from "../shared/state.js";
import type { DraftStepInput } from "./step.js";

export const MAX_DISCOVERY_FOLLOW_UPS = 2;

export interface DraftRouteInput extends Record<string, unknown> {
  readonly revision: ArchitectureRevisionResult;
  readonly draftInput: DraftStepInput;
  readonly nextFollowUp: (input: DiscoveryStepInput) => ContinuationResult;
}

export async function routeAfterDraft(input: DraftRouteInput): Promise<ContinuationResult> {
  if (!input.revision.needsUserInput) {
    return fail({
      code: "architecture_charter_review_pending",
      message:
        "The proposal is ready for independent review. The review loop is implemented in Story 3 and is intentionally outside this implementation slice.",
      details: {
        blockingQuestionIds: [],
        reviewCycle: input.draftInput.reviewCycle,
        draftAttempt: input.draftInput.draftAttempt,
      },
    });
  }

  const followUps = await loadDiscoveryFollowUps();
  if (followUps >= MAX_DISCOVERY_FOLLOW_UPS) {
    return fail({
      code: "architecture_charter_discovery_followups_exhausted",
      message: `Discovery follow-up budget exhausted after ${followUps} launches; the limit is ${MAX_DISCOVERY_FOLLOW_UPS}.`,
      details: {
        discoveryFollowUps: followUps,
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
    return fail({
      code: "architecture_charter_missing_discovery",
      message:
        "Cannot launch discovery follow-up because no complete discovery evidence is available in run state.",
      details: { blockingQuestionIds: input.revision.blockingQuestionIds },
    });
  }

  await setPendingFollowUpBlockingIds(blockingQuestions.map((question) => question.id));

  return input.nextFollowUp({
    mode: input.draftInput.mode,
    projectName: input.draftInput.projectName,
    context: input.draftInput.context,
    priorTranscript: discovery.transcript,
    priorObservations: discovery.observations,
    priorOpenQuestions: discovery.openQuestions,
    latestReview: input.draftInput.latestReview,
    blockingQuestions,
    followUpNumber: followUps + 1,
  });
}
