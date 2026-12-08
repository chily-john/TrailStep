import { type ContinuationResult, document, type StepFactory, step } from "@trailstep/authoring";

import { renderCoverageMatrix, renderUnchecked } from "../inventory/types.js";
import { renderAdvisories, renderProposal } from "../shared/render.js";
import type {
  ArchitectureCharterDecisionOutput,
  ArchitectureCharterLimitsOutput,
  ArchitectureCharterOutput,
  ArchitectureProposal,
  ArchitectureReviewResult,
  CoverageCell,
} from "../shared/schemas.js";
import {
  type DecisionArtifact,
  loadDiscoveryFollowUps,
  loadHumanRevisions,
  loadLatestDiscoveryArtifacts,
  loadReviewCycles,
} from "../shared/state.js";
import type { PublishAcceptedArtifactsInput } from "./published-step.js";

export interface AcceptedArtifactsInput extends Record<string, unknown> {
  readonly proposal: ArchitectureProposal;
  readonly projectName?: string;
  readonly checkpointId: string;
  readonly acceptanceNotes?: string;
  readonly latestReview?: ArchitectureReviewResult;
  readonly inventoryRef?: string;
  readonly coverage?: readonly CoverageCell[];
}

export interface AcceptedArtifactsStepOptions extends Record<string, unknown> {
  readonly nextPublish: (input: PublishAcceptedArtifactsInput) => ContinuationResult;
}

/**
 * Renders a separate accepted artifact set. Proposal documents from earlier
 * steps are never rewritten; this step receives its own numbered directory.
 * The discovery report and transcript remain the latest evidence artifacts and
 * are referenced, not duplicated into the accepted set.
 *
 * Rendering stays inside the run directory. The accepted set is published into
 * the target project by the following step, so a failure to publish never
 * leaves the accepted artifacts half-written or missing.
 */
export function createAcceptedArtifactsStep(
  options: AcceptedArtifactsStepOptions,
): StepFactory<AcceptedArtifactsInput, AcceptedArtifactsInput> {
  return step({ id: "render-accepted-artifacts" }).do(
    async (input: AcceptedArtifactsInput): Promise<ContinuationResult> => {
      const rendered = renderProposal(input.proposal, {
        projectName: input.projectName,
        status: "accepted",
        acceptance: {
          checkpointId: input.checkpointId,
          ...(input.acceptanceNotes === undefined ? {} : { notes: input.acceptanceNotes }),
        },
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

      const evidence = await loadLatestDiscoveryArtifacts();
      if (!evidence) {
        // The graph records discovery evidence before any proposal can be accepted,
        // so a missing artifact means the run state itself is corrupt. This is an
        // internal invariant failure, not an architecture-charter contract code.
        throw new Error(
          "Cannot render accepted artifacts because the latest discovery report and transcript are unavailable in run state.",
        );
      }

      const [discoveryFollowUps, reviewCycles, humanRevisions] = await Promise.all([
        loadDiscoveryFollowUps(),
        loadReviewCycles(),
        loadHumanRevisions(),
      ]);

      const decisionOutputs: ArchitectureCharterDecisionOutput[] = decisions.map((decision) => ({
        id: decision.id,
        path: decision.document.path,
      }));

      // The accepted set carries the charter's stated limits, generated only
      // from structured run state: the merged coverage ledger and the final
      // review's advisory findings. Unchecked is always rendered (an empty page
      // for greenfield); the full matrix is rendered only when a ledger exists.
      const limits: {
        coveragePath?: string;
        uncheckedPath?: string;
        advisoriesPath?: string;
      } = {};
      if (input.coverage !== undefined) {
        const coverage = await document(
          renderCoverageMatrix(input.coverage, {
            inventoryPath: input.inventoryRef,
          }),
        );
        limits.coveragePath = coverage.path;
      }
      const unchecked = await document(renderUnchecked(input.coverage ?? []));
      limits.uncheckedPath = unchecked.path;
      const advisories = await document(renderAdvisories(input.latestReview));
      limits.advisoriesPath = advisories.path;

      const output: ArchitectureCharterOutput = {
        status: "accepted",
        charterPath: charter.path,
        openQuestionsPath: openQuestions.path,
        decisions: decisionOutputs,
        discoveryReportPath: evidence.report.path,
        transcriptPath: evidence.transcript.path,
        discoveryFollowUps,
        reviewCycles,
        humanRevisions,
        limits: limits as ArchitectureCharterLimitsOutput,
      };

      return options.nextPublish({
        accepted: output,
        checkpointId: input.checkpointId,
        ...(input.projectName === undefined ? {} : { projectName: input.projectName }),
      });
    },
  );
}
