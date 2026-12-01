import { type ContinuationResult, document, type StepFactory, step } from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import type { DraftStepInput } from "../draft/step.js";
import type { ReviewStepInput } from "../review/step.js";
import { renderProposal } from "../shared/render.js";
import type { ArchitectureRevisionResult } from "../shared/schemas.js";
import {
  type DecisionArtifact,
  type ProposalArtifacts,
  persistProposalArtifacts,
} from "../shared/state.js";
import { routeAfterRender } from "./route.js";

export interface RenderProposalInput extends DraftStepInput {
  readonly revision: ArchitectureRevisionResult;
}

export interface RenderProposalOptions extends Record<string, unknown> {
  readonly nextFollowUp: (input: DiscoveryStepInput) => ContinuationResult;
  readonly nextReview: (input: ReviewStepInput) => ContinuationResult;
}

/**
 * Renders the structured proposal into immutable per-attempt run documents
 * before either independent review or a discovery follow-up. Each execution
 * gets its own numbered step directory, so a later attempt never overwrites
 * an earlier proposal.
 */
export function createRenderProposalStep(
  options: RenderProposalOptions,
): StepFactory<RenderProposalInput, RenderProposalInput> {
  return step({ id: "render-proposal" }).do(
    async (input: RenderProposalInput): Promise<ContinuationResult> => {
      const rendered = renderProposal(input.revision.proposal, {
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

      const artifacts: ProposalArtifacts = { charter, openQuestions, decisions };
      await persistProposalArtifacts(artifacts);

      if (input.revision.needsUserInput) {
        return routeAfterRender({
          revision: input.revision,
          draftInput: input,
          nextFollowUp: options.nextFollowUp,
        });
      }

      const firstAttemptOfCycle = input.draftAttempt <= 1;
      return options.nextReview({
        ...input,
        proposal: input.revision.proposal,
        artifacts,
        consistencyRetried: false,
        previousEmptyReview: undefined,
        // A review only receives the delta inside its own cycle. A fresh cycle
        // (initial, post-follow-up, or human revision) starts from the current
        // proposal alone.
        previousProposal: firstAttemptOfCycle ? undefined : input.previousProposal,
        priorReviews: firstAttemptOfCycle ? undefined : input.priorReviews,
      });
    },
  );
}
