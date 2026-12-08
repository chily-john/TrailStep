import { type ContinuationResult, type StepFactory, step } from "@trailstep/authoring";

import type { CheckpointExhaustion } from "../approval/message.js";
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
  /** The exact proposal the previous review saw; present after the first attempt. */
  readonly previousProposal?: ArchitectureProposal;
  /** Earlier reviews in this cycle, oldest first; present after the first attempt. */
  readonly priorReviews?: readonly {
    readonly draftAttempt: number;
    readonly review: ArchitectureReviewResult;
  }[];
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
        verification: output.verification,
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
          verification: review.verification,
        };
      }

      const priorBlockingLocations = input.priorReviews?.flatMap(({ review: priorReview }) =>
        priorReview.requiredImprovements
          .filter((finding) => finding.severity === "blocking")
          .map((finding) => finding.location),
      );
      const normalized = normalizeReviewResult(review, input.proposal, {
        ...(priorBlockingLocations === undefined
          ? {}
          : { priorBlockingLocations: [...new Set(priorBlockingLocations)] }),
        ...(input.inventory === undefined ? {} : { inventory: input.inventory }),
        ...(input.coverage === undefined ? {} : { coverage: input.coverage }),
        ...(input.confirmedInferences === undefined
          ? {}
          : { confirmedInferences: input.confirmedInferences }),
      });
      await persistReviewResult(normalized.review);

      if (normalized.passed) {
        return options.nextCheckpoint(checkpointInput(input, normalized.review));
      }

      if (input.draftAttempt >= MAX_DRAFTS_PER_REVIEW_CYCLE) {
        return options.nextCheckpoint(
          checkpointInput(input, normalized.review, {
            draftAttempt: input.draftAttempt,
            reviewCycle: input.reviewCycle,
            outstandingBlocking: normalized.review.requiredImprovements.filter(
              (finding) => finding.severity === "blocking",
            ).length,
          }),
        );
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
        priorReviews: [
          ...(input.priorReviews ?? []),
          { draftAttempt: input.draftAttempt, review: normalized.review },
        ],
        idLedger: input.idLedger,
        resolvedBlockingIds: input.resolvedBlockingIds,
        nextFollowUpNumber: input.nextFollowUpNumber,
        draftAttempt: input.draftAttempt + 1,
        reviewCycle: input.reviewCycle,
        inventory: input.inventory,
        inventoryRef: input.inventoryRef,
        inventorySource: input.inventorySource,
        inventoryDocument: input.inventoryDocument,
        coverage: input.coverage,
        coverageDocument: input.coverageDocument,
        recon: input.recon,
        reconDocument: input.reconDocument,
        researchResolutions: input.researchResolutions,
        compiledResearch: input.compiledResearch,
        discoveryDecision: input.discoveryDecision,
        confirmedInferences: input.confirmedInferences,
      });
    });
}

function checkpointInput(
  input: ReviewStepInput,
  review: ArchitectureReviewResult,
  exhaustion?: CheckpointExhaustion,
): CheckpointStepInput {
  return {
    mode: input.mode,
    projectName: input.projectName,
    context: input.context,
    transcript: input.transcript,
    observations: input.observations,
    blockingQuestions: input.blockingQuestions,
    proposal: input.proposal,
    artifacts: input.artifacts,
    latestReview: review,
    idLedger: input.idLedger,
    resolvedBlockingIds: input.resolvedBlockingIds,
    nextFollowUpNumber: input.nextFollowUpNumber,
    draftAttempt: input.draftAttempt,
    reviewCycle: input.reviewCycle,
    emptyRevisions: 0,
    inventory: input.inventory,
    inventoryRef: input.inventoryRef,
    inventorySource: input.inventorySource,
    inventoryDocument: input.inventoryDocument,
    coverage: input.coverage,
    coverageDocument: input.coverageDocument,
    recon: input.recon,
    reconDocument: input.reconDocument,
    researchResolutions: input.researchResolutions,
    compiledResearch: input.compiledResearch,
    discoveryDecision: input.discoveryDecision,
    confirmedInferences: input.confirmedInferences,
    ...(exhaustion === undefined ? {} : { exhaustion }),
  };
}
