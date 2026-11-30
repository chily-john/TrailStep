import { type ContinuationResult, document, done, step } from "@trailstep/authoring";

import { renderProposal } from "../shared/render.js";
import type {
  ArchitectureCharterDecisionOutput,
  ArchitectureCharterOutput,
  ArchitectureProposal,
} from "../shared/schemas.js";
import {
  type DecisionArtifact,
  loadDiscoveryFollowUps,
  loadHumanRevisions,
  loadLatestDiscoveryArtifacts,
  loadReviewCycles,
} from "../shared/state.js";

export interface AcceptedArtifactsInput extends Record<string, unknown> {
  readonly proposal: ArchitectureProposal;
  readonly projectName?: string;
  readonly checkpointId: string;
  readonly acceptanceNotes?: string;
}

/**
 * Renders a separate accepted artifact set. Proposal documents from earlier
 * steps are never rewritten; this step receives its own numbered directory.
 * The discovery report and transcript remain the latest evidence artifacts and
 * are referenced, not duplicated into the accepted set.
 */
export const acceptedArtifactsStep = step({ id: "render-accepted-artifacts" }).do(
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
    };

    return done(output);
  },
);
