import {
  type ContinuationResult,
  document,
  fail,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";

import type { DraftStepInput } from "../draft/step.js";
import { emptyIdLedger } from "../shared/proposal.js";
import { renderDiscoveryReport, renderTranscript } from "../shared/render.js";
import {
  type ArchitectureObservation,
  type ArchitectureReviewResult,
  type DiscoveryResult,
  type DraftOpenQuestion,
  discoveryResult,
} from "../shared/schemas.js";
import {
  ARCHITECTURE_CHARTER_STATE_KEYS,
  incrementDiscoveryFollowUps,
  loadIdLedger,
  loadLatestProposal,
  loadReviewCycles,
  recordDiscoveryEvidence,
  recordFollowUpReviewCycle,
  recordInitialReviewCycle,
  recordResolvedFromDiscovery,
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
        await recordResolvedFromDiscovery(output);
      } else {
        await recordInitialReviewCycle();
      }

      return options.nextDraft({
        entryPoint: options.followUp ? "post-follow-up" : "initial",
        mode: input.mode,
        projectName: input.projectName,
        context: input.context,
        transcript: output.transcript,
        observations: output.observations,
        blockingQuestions: input.blockingQuestions,
        latestReview: input.latestReview,
        previousProposal: options.followUp ? await loadLatestProposal() : undefined,
        idLedger: options.followUp ? await loadIdLedger() : emptyIdLedger(),
        draftAttempt: 1,
        reviewCycle: await loadReviewCycles(),
      });
    });
}
