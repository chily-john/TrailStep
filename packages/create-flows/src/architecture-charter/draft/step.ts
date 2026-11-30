import {
  type ContinuationResult,
  document,
  fail,
  type StepFactory,
  step,
} from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import {
  type ArchitectureIdLedger,
  advanceIdLedger,
  validateRevisionRouting,
} from "../shared/proposal.js";
import { renderProposal } from "../shared/render.js";
import {
  type ArchitectureObservation,
  type ArchitectureProposal,
  type ArchitectureReviewResult,
  type ArchitectureRevisionResult,
  architectureRevisionResult,
  type DraftOpenQuestion,
} from "../shared/schemas.js";
import {
  type DecisionArtifact,
  loadResolvedBlockingIds,
  persistDraftResult,
  recordResolvedFromProposal,
} from "../shared/state.js";
import { draftPrompt } from "./prompt.js";
import { routeAfterDraft } from "./route.js";

export type DraftEntryPoint = "initial" | "reviewer-revision" | "post-follow-up" | "human-revision";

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
  readonly idLedger: ArchitectureIdLedger;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
}

export interface DraftStepOptions extends Record<string, unknown> {
  readonly nextFollowUp: (input: DiscoveryStepInput) => ContinuationResult;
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
      const resolvedBlockingIds = await loadResolvedBlockingIds();
      const routing = validateRevisionRouting(output, {
        previouslyBlockingIds: input.blockingQuestions.map((question) => question.id),
        resolvedBlockingIds,
      });

      if (!routing.valid) {
        // Story 3 replaces this deterministic failure with one bounded
        // correction re-prompt that echoes these exact ids and the current
        // unresolved blocking set.
        return fail({
          code: "architecture_charter_revision_routing_invalid",
          message: "Draft revision result violates the blocking-question routing invariants.",
          details: {
            invalidBlockingQuestionIds: routing.invalidBlockingQuestionIds,
            unresolvedBlockingIds: routing.unresolvedBlockingIds,
            diagnostics: routing.diagnostics,
            entryPoint: input.entryPoint,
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

      const rendered = renderProposal(output.proposal, {
        projectName: input.projectName,
        status: "proposed",
      });
      const charter = await document(rendered.charter);
      const openQuestions = await document(rendered.openQuestions);
      const decisions: DecisionArtifact[] = [];
      for (const decision of rendered.decisions) {
        decisions.push({
          id: decision.id,
          document: await document(decision.content),
        });
      }

      await recordResolvedFromProposal(output.proposal);
      await persistDraftResult({
        revision: output,
        ledger: ledger.ledger,
        artifacts: { charter, openQuestions, decisions },
        draftAttempt: input.draftAttempt,
        reviewCycle: input.reviewCycle,
      });

      return routeAfterDraft({
        revision: output,
        draftInput: input,
        nextFollowUp: options.nextFollowUp,
      });
    });
}
