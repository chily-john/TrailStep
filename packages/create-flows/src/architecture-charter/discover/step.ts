import {
  type ContinuationResult,
  document,
  fail,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";

import type { DraftStepInput } from "../draft/step.js";
import { type ArchitectureIdLedger, emptyIdLedger, sortedUnique } from "../shared/proposal.js";
import { renderDiscoveryReport, renderTranscript } from "../shared/render.js";
import {
  type ArchitectureObservation,
  type ArchitectureProposal,
  type ArchitectureReviewResult,
  type DiscoveryResult,
  type DraftOpenQuestion,
  discoveryResult,
} from "../shared/schemas.js";
import {
  ARCHITECTURE_CHARTER_STATE_KEYS,
  incrementDiscoveryFollowUps,
  recordDiscoveryEvidence,
  recordFollowUpReviewCycle,
  recordInitialReviewCycle,
} from "../shared/state.js";
import { discoveryPrompt } from "./prompt.js";

export interface DiscoveryStepInput extends Record<string, unknown> {
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly priorTranscript?: string;
  readonly priorObservations?: readonly ArchitectureObservation[];
  readonly priorOpenQuestions?: readonly DraftOpenQuestion[];
  readonly latestReview?: ArchitectureReviewResult;
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly followUpNumber: number;
  /**
   * Deterministic redraft context threaded through the graph. These values are
   * carried in step inputs rather than reloaded from run state so replaying a
   * completed step judges it with the same context it originally saw.
   */
  readonly nextFollowUpNumber?: number;
  readonly idLedger?: ArchitectureIdLedger;
  readonly resolvedBlockingIds?: readonly string[];
  readonly reviewCycle?: number;
  readonly previousProposal?: ArchitectureProposal;
}

export interface DiscoveryStepOptions extends Record<string, unknown> {
  readonly id: "discover" | "discover-follow-up";
  readonly followUp: boolean;
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
}

export function createDiscoveryStep(
  options: DiscoveryStepOptions,
): StepFactory<DiscoveryStepInput, DiscoveryResult> {
  return step({ id: options.id })
    .prompt(discoveryPrompt, {
      agent: "architect",
      mode: "interactive",
      output: discoveryResult,
    })
    .do(async (output, input): Promise<ContinuationResult> => {
      const report = await document(
        renderDiscoveryReport({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          terminalRoute: output.terminalRoute,
          observations: output.observations,
          openQuestions: output.openQuestions,
          followUpNumber: input.followUpNumber,
          abortReason: output.abortReason,
        }),
      );
      const transcript = await document(renderTranscript(output.transcript));

      await recordDiscoveryEvidence({
        discovery: output,
        artifacts: { report, transcript },
      });
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.mode, input.mode);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.projectName, input.projectName ?? null);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.context, input.context ?? null);

      if (options.followUp) {
        await incrementDiscoveryFollowUps(input.followUpNumber);
      }

      if (output.terminalRoute === "aborted") {
        return fail({
          code: "architecture_charter_discovery_aborted",
          message:
            output.abortReason?.trim() ||
            "Interactive architecture discovery was aborted by the user.",
          details: {
            transcriptPath: transcript.path,
            discoveryReportPath: report.path,
            followUpNumber: input.followUpNumber,
          },
        });
      }

      if (options.followUp) {
        await recordFollowUpReviewCycle(input.followUpNumber);
      } else {
        await recordInitialReviewCycle();
      }

      const resolvedFromDiscovery = options.followUp
        ? input.blockingQuestions
            .filter((question) => {
              const current = output.openQuestions.find(
                (candidate) => candidate.id === question.id,
              );
              return (
                current !== undefined &&
                !current.blocksAcceptance &&
                Boolean(current.resolution?.trim())
              );
            })
            .map((question) => question.id)
        : [];

      return options.nextDraft({
        entryPoint: options.followUp ? "post-follow-up" : "initial",
        mode: input.mode,
        projectName: input.projectName,
        context: input.context,
        transcript: output.transcript,
        observations: output.observations,
        blockingQuestions: input.blockingQuestions,
        latestReview: input.latestReview,
        previousProposal: options.followUp ? input.previousProposal : undefined,
        idLedger: options.followUp ? (input.idLedger ?? emptyIdLedger()) : emptyIdLedger(),
        resolvedBlockingIds: sortedUnique([
          ...(input.resolvedBlockingIds ?? []),
          ...resolvedFromDiscovery,
        ]),
        nextFollowUpNumber: options.followUp ? (input.nextFollowUpNumber ?? 2) : 1,
        draftAttempt: 1,
        reviewCycle: options.followUp ? (input.reviewCycle ?? 1) + 1 : 1,
      });
    });
}
