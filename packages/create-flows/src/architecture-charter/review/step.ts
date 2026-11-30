import { type ContinuationResult, fail, type StepFactory, step } from "@trailstep/authoring";

import type { CheckpointStepInput } from "../approval/step.js";
import type { DraftStepInput } from "../draft/step.js";
import {
  type ArchitectureProposal,
  type ArchitectureReviewResult,
  architectureReviewResult,
} from "../shared/schemas.js";
import { type ProposalArtifacts, persistReviewResult } from "../shared/state.js";
import { reviewPrompt } from "./prompt.js";
import {
  MAX_DRAFTS_PER_REVIEW_CYCLE,
  normalizeReviewResult,
  synthesizeEmptyRejectionFinding,
} from "./route.js";

export interface ReviewStepInput extends DraftStepInput {
  readonly proposal: ArchitectureProposal;
  readonly artifacts: ProposalArtifacts;
  /** True only for the single consistency re-prompt after an empty rejection. */
  readonly consistencyRetried?: boolean;
  readonly previousEmptyReview?: ArchitectureReviewResult;
}

export interface ReviewStepOptions extends Record<string, unknown> {
  readonly nextReview: (input: ReviewStepInput) => ContinuationResult;
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
  readonly nextCheckpoint: (input: CheckpointStepInput) => ContinuationResult;
}

export function createReviewStep(
  options: ReviewStepOptions,
): StepFactory<ReviewStepInput, ArchitectureReviewResult> {
  return step({ id: "review-proposal" })
    .prompt(reviewPrompt, {
      agent: "architectureReviewer",
      mode: "working",
      output: architectureReviewResult,
    })
    .do(async (output, input): Promise<ContinuationResult> => {
      let review: ArchitectureReviewResult = {
        passed: output.passed,
        summary: output.summary,
        requiredImprovements: output.requiredImprovements,
      };

      if (!review.passed && review.requiredImprovements.length === 0) {
        if (!input.consistencyRetried) {
          return options.nextReview({
            ...input,
            consistencyRetried: true,
            previousEmptyReview: review,
          });
        }

        review = {
          passed: false,
          summary: review.summary,
          requiredImprovements: [synthesizeEmptyRejectionFinding()],
        };
      }

      const normalized = normalizeReviewResult(review, input.proposal);
      await persistReviewResult(normalized.review);

      if (normalized.passed) {
        return options.nextCheckpoint({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          transcript: input.transcript,
          observations: input.observations,
          blockingQuestions: input.blockingQuestions,
          proposal: input.proposal,
          artifacts: input.artifacts,
          latestReview: normalized.review,
          idLedger: input.idLedger,
          resolvedBlockingIds: input.resolvedBlockingIds,
          nextFollowUpNumber: input.nextFollowUpNumber,
          draftAttempt: input.draftAttempt,
          reviewCycle: input.reviewCycle,
          emptyRevisions: 0,
        });
      }

      if (input.draftAttempt >= MAX_DRAFTS_PER_REVIEW_CYCLE) {
        return fail({
          code: "architecture_charter_review_exhausted",
          message: `Review exhausted after ${MAX_DRAFTS_PER_REVIEW_CYCLE} drafts in review cycle ${input.reviewCycle}. The latest proposal and review are preserved in the run artifacts.`,
          details: {
            draftAttempt: input.draftAttempt,
            maxDraftsPerReviewCycle: MAX_DRAFTS_PER_REVIEW_CYCLE,
            reviewCycle: input.reviewCycle,
            charterPath: input.artifacts.charter.path,
            openQuestionsPath: input.artifacts.openQuestions.path,
            decisionPaths: input.artifacts.decisions.map((decision) => ({
              id: decision.id,
              path: decision.document.path,
            })),
            latestReview: normalized.review,
          },
        });
      }

      return options.nextDraft({
        entryPoint: "reviewer-revision",
        mode: input.mode,
        projectName: input.projectName,
        context: input.context,
        transcript: input.transcript,
        observations: input.observations,
        blockingQuestions: input.blockingQuestions,
        latestReview: normalized.review,
        previousProposal: input.proposal,
        idLedger: input.idLedger,
        resolvedBlockingIds: input.resolvedBlockingIds,
        nextFollowUpNumber: input.nextFollowUpNumber,
        draftAttempt: input.draftAttempt + 1,
        reviewCycle: input.reviewCycle,
      });
    });
}
