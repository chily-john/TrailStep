import {
  type ContinuationResult,
  type Document,
  document,
  fail,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";

import type { DraftStepInput } from "../draft/step.js";
import {
  type ArchitectureInventory,
  mergeCoverage,
  renderCoverageMatrix,
} from "../inventory/types.js";
import { type ArchitectureIdLedger, emptyIdLedger, sortedUnique } from "../shared/proposal.js";
import { renderDiscoveryReport, renderTranscript } from "../shared/render.js";
import {
  type ArchitectureCompiledResearch,
  type ArchitectureDiscoveryDecision,
  type ArchitectureObservation,
  type ArchitectureProposal,
  type ArchitectureReconResult,
  type ArchitectureResearchResult,
  type ArchitectureReviewResult,
  type CoverageCell,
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
  /**
   * Deterministic coverage denominator threaded from the inventory step. The
   * inventory is never re-read on a follow-up: the step input records exactly
   * what discovery saw, so a replayed step is judged with the same ledger.
   */
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  /** Evidence-first context threaded from reconnaissance and research. */
  readonly recon?: ArchitectureReconResult;
  readonly reconDocument?: Document;
  readonly researchResolutions?: readonly ArchitectureResearchResult[];
  readonly compiledResearch?: ArchitectureCompiledResearch;
  readonly discoveryDecision?: ArchitectureDiscoveryDecision;
  readonly confirmedInferences?: DiscoveryResult["confirmedInferences"];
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
      requiresHumanTurn: true,
    })
    .do(async (output, input): Promise<ContinuationResult> => {
      if (output.humanTurns !== undefined && output.humanTurns < 1) {
        return fail({
          code: "architecture_charter_discovery_human_turn_required",
          message:
            "Architecture discovery requires at least one human turn before it can complete. Ask the user, wait for their reply, and pass the actual count with --human-turns <n>.",
          details: { humanTurns: output.humanTurns },
        });
      }

      const report = await document(
        renderDiscoveryReport({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          terminalRoute: output.terminalRoute,
          observations: mergedObservations(input, output),
          openQuestions: output.openQuestions,
          followUpNumber: input.followUpNumber,
          abortReason: output.abortReason,
          ...(input.discoveryDecision === undefined
            ? {}
            : { sessionReason: input.discoveryDecision.reason }),
        }),
      );
      const transcript = await document(renderTranscript(output.transcript));

      const coverageMerge =
        input.inventory === undefined
          ? undefined
          : mergeCoverage(input.coverage ?? [], output.coverage ?? []);
      const coverageDocument =
        coverageMerge === undefined
          ? undefined
          : await document(
              renderCoverageMatrix(coverageMerge.cells, {
                inventoryPath: input.inventoryDocument?.path,
              }),
            );

      const discovery: DiscoveryResult = {
        ...output,
        observations: mergedObservations(input, output),
        ...(coverageMerge === undefined ? {} : { coverage: coverageMerge.cells }),
      };

      await recordDiscoveryEvidence({
        discovery,
        artifacts: { report, transcript },
      });
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.mode, input.mode);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.projectName, input.projectName ?? null);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.context, input.context ?? null);
      if (input.discoveryDecision !== undefined) {
        await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryDecision, input.discoveryDecision);
      }
      if (input.recon !== undefined) {
        await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.recon, input.recon);
      }
      if (input.compiledResearch !== undefined) {
        await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.research, input.compiledResearch);
      }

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
        observations: discovery.observations,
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
        inventory: input.inventory,
        inventoryRef: input.inventoryRef,
        inventorySource: input.inventorySource,
        inventoryDocument: input.inventoryDocument,
        coverage: coverageMerge?.cells,
        coverageDocument,
        recon: input.recon,
        reconDocument: input.reconDocument,
        researchResolutions: input.researchResolutions,
        compiledResearch: input.compiledResearch,
        discoveryDecision: input.discoveryDecision,
        confirmedInferences: mergeInferenceConfirmations(
          input.confirmedInferences,
          output.confirmedInferences,
        ),
      });
    });
}

/**
 * Follow-up discovery returns the complete conversation, but a confirmation
 * from the earlier session must survive unless the follow-up replaces that
 * question's decision.
 */
function mergeInferenceConfirmations(
  prior: DiscoveryResult["confirmedInferences"],
  current: DiscoveryResult["confirmedInferences"],
): NonNullable<DiscoveryResult["confirmedInferences"]> {
  const byQuestionId = new Map<
    string,
    NonNullable<DiscoveryResult["confirmedInferences"]>[number]
  >();
  for (const confirmation of prior ?? []) {
    byQuestionId.set(confirmation.questionId, confirmation);
  }
  for (const confirmation of current ?? []) {
    byQuestionId.set(confirmation.questionId, confirmation);
  }
  return [...byQuestionId.values()];
}

/** Reconnaissance observations survive even if discovery returns a shorter list. */
function mergedObservations(
  input: DiscoveryStepInput,
  output: DiscoveryResult,
): readonly ArchitectureObservation[] {
  const merged = [...(input.recon?.observations ?? []), ...output.observations];
  const seen = new Set<string>();
  return merged.filter((observation) => {
    const key = JSON.stringify(observation);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
