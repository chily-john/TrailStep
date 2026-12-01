import { type ContinuationResult, fail, type StepFactory, step } from "@trailstep/authoring";

import type { RenderProposalInput } from "../render/step.js";
import {
  type ArchitectureIdLedger,
  advanceIdLedger,
  sortedUnique,
  validateRevisionRouting,
} from "../shared/proposal.js";
import {
  type ArchitectureObservation,
  type ArchitectureProposal,
  type ArchitectureReviewResult,
  type ArchitectureRevisionResult,
  architectureRevisionResult,
  type DraftOpenQuestion,
} from "../shared/schemas.js";
import { persistDraftRevision } from "../shared/state.js";
import { draftPrompt } from "./prompt.js";

export type DraftEntryPoint = "initial" | "reviewer-revision" | "post-follow-up" | "human-revision";

export interface RoutingCorrectionDetails extends Record<string, unknown> {
  readonly invalidBlockingQuestionIds: readonly string[];
  readonly unresolvedBlockingIds: readonly string[];
  readonly diagnostics: readonly string[];
  readonly invalidRevision: ArchitectureRevisionResult;
}

export interface PriorReview extends Record<string, unknown> {
  readonly draftAttempt: number;
  readonly review: ArchitectureReviewResult;
}

export interface DraftStepInput extends Record<string, unknown> {
  readonly entryPoint: DraftEntryPoint;
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly transcript: string;
  readonly observations: readonly ArchitectureObservation[];
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly latestReview?: ArchitectureReviewResult;
  readonly humanFeedback?: string;
  readonly previousProposal?: ArchitectureProposal;
  /**
   * Reviews already returned in the current review cycle, oldest first. A
   * reviewer-revision draft passes them through unchanged so the next review
   * can verify earlier findings instead of re-reviewing from scratch.
   */
  readonly priorReviews?: readonly PriorReview[];
  readonly idLedger: ArchitectureIdLedger;
  readonly resolvedBlockingIds: readonly string[];
  readonly nextFollowUpNumber: number;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  /**
   * Present only on the single bounded correction re-prompt after a
   * schema-valid revision result violated the routing invariants. A correction
   * re-prompt keeps the same draft attempt and never launches a follow-up.
   */
  readonly routingCorrection?: RoutingCorrectionDetails;
}

export interface DraftStepOptions extends Record<string, unknown> {
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
  readonly nextRender: (input: RenderProposalInput) => ContinuationResult;
}

export function createDraftStep(
  options: DraftStepOptions,
): StepFactory<DraftStepInput, ArchitectureRevisionResult> {
  return step({ id: "draft-proposal" })
    .prompt(draftPrompt, {
      agent: "architect",
      mode: "working",
      output: architectureRevisionResult,
    })
    .do(async (output, input): Promise<ContinuationResult> => {
      const routing = validateRevisionRouting(output, {
        previouslyBlockingIds: input.blockingQuestions.map((question) => question.id),
        resolvedBlockingIds: input.resolvedBlockingIds,
      });

      if (!routing.valid) {
        if (input.routingCorrection) {
          return fail({
            code: "architecture_charter_revision_routing_invalid",
            message:
              "Draft revision result still violates the blocking-question routing invariants after the one bounded correction re-prompt.",
            details: {
              invalidBlockingQuestionIds: routing.invalidBlockingQuestionIds,
              unresolvedBlockingIds: routing.unresolvedBlockingIds,
              diagnostics: routing.diagnostics,
              entryPoint: input.entryPoint,
              originalDiagnostics: input.routingCorrection.diagnostics,
            },
          });
        }

        return options.nextDraft({
          ...input,
          routingCorrection: {
            invalidBlockingQuestionIds: routing.invalidBlockingQuestionIds,
            unresolvedBlockingIds: routing.unresolvedBlockingIds,
            diagnostics: routing.diagnostics,
            invalidRevision: output,
          },
        });
      }

      const ledger = advanceIdLedger(input.idLedger, output.proposal);
      if (ledger.diagnostics.length > 0) {
        return fail({
          code: "architecture_charter_ids_unstable",
          message: "Draft proposal violates stable-id rules.",
          details: {
            diagnostics: ledger.diagnostics,
            usedDecisionIds: ledger.ledger.usedDecisionIds,
            retiredDecisionIds: ledger.ledger.retiredDecisionIds,
            usedQuestionIds: ledger.ledger.usedQuestionIds,
            retiredQuestionIds: ledger.ledger.retiredQuestionIds,
          },
        });
      }

      const resolvedBlockingIds = sortedUnique([
        ...input.resolvedBlockingIds,
        ...input.blockingQuestions
          .filter((question) => {
            const current = output.proposal.openQuestions.find(
              (candidate) => candidate.id === question.id,
            );
            return (
              current === undefined ||
              (!current.blocksAcceptance && Boolean(current.resolution?.trim()))
            );
          })
          .map((question) => question.id),
      ]);

      await persistDraftRevision({
        revision: output,
        ledger: ledger.ledger,
        draftAttempt: input.draftAttempt,
        reviewCycle: input.reviewCycle,
      });

      return options.nextRender({
        ...input,
        routingCorrection: undefined,
        revision: output,
        idLedger: ledger.ledger,
        resolvedBlockingIds,
      });
    });
}
