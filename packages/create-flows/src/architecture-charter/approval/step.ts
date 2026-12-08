import {
  type ContinuationResult,
  type Document,
  fail,
  type StepFactory,
  step,
} from "@trailstep/authoring";

import type { DraftStepInput } from "../draft/step.js";
import type { ArchitectureInventory } from "../inventory/types.js";
import type {
  ArchitectureCompiledResearch,
  ArchitectureDiscoveryDecision,
  ArchitectureInferenceConfirmation,
  ArchitectureObservation,
  ArchitectureProposal,
  ArchitectureReconResult,
  ArchitectureResearchResult,
  ArchitectureReviewResult,
  CoverageCell,
  DraftOpenQuestion,
} from "../shared/schemas.js";
import {
  nextCheckpointWaitId,
  type ProposalArtifacts,
  recordHumanRevision,
} from "../shared/state.js";
import type { AcceptedArtifactsInput } from "./accepted-step.js";
import { checkpointWaitOutput, findCheckpointAnswer, parseCheckpointAnswer } from "./answer.js";
import { buildCheckpointMessage, type CheckpointExhaustion } from "./message.js";

export interface CheckpointStepInput extends Record<string, unknown> {
  readonly mode: "greenfield" | "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly transcript: string;
  readonly observations: readonly ArchitectureObservation[];
  readonly blockingQuestions: readonly DraftOpenQuestion[];
  readonly proposal: ArchitectureProposal;
  readonly artifacts: ProposalArtifacts;
  readonly latestReview: ArchitectureReviewResult;
  /**
   * Present when the reviewer's draft budget ran out and the workflow parked
   * the proposal at this checkpoint instead of failing the run.
   */
  readonly exhaustion?: CheckpointExhaustion;
  readonly idLedger: DraftStepInput["idLedger"];
  readonly resolvedBlockingIds: readonly string[];
  readonly nextFollowUpNumber: number;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  readonly emptyRevisions?: number;
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  readonly recon?: ArchitectureReconResult;
  readonly reconDocument?: Document;
  readonly researchResolutions?: readonly ArchitectureResearchResult[];
  readonly compiledResearch?: ArchitectureCompiledResearch;
  readonly discoveryDecision?: ArchitectureDiscoveryDecision;
  readonly confirmedInferences?: readonly ArchitectureInferenceConfirmation[];
}

export interface CheckpointStepOptions extends Record<string, unknown> {
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
  readonly nextCheckpoint: (input: CheckpointStepInput) => ContinuationResult;
  readonly nextAccepted: (input: AcceptedArtifactsInput) => ContinuationResult;
}

export function createCheckpointStep(
  options: CheckpointStepOptions,
): StepFactory<CheckpointStepInput, CheckpointStepInput> {
  return step({ id: "human-checkpoint" })
    .wait(async (context) => {
      const input = context.input as CheckpointStepInput;
      return {
        id: await nextCheckpointWaitId(),
        kind: "input",
        message: buildCheckpointMessage(input),
        output: checkpointWaitOutput,
      };
    })
    .do(async (context, input): Promise<ContinuationResult> => {
      const checkpoint = input as CheckpointStepInput;
      const found = findCheckpointAnswer(context.waits);
      const answer = found ? parseCheckpointAnswer(found.value) : undefined;

      if (!found || !answer) {
        return fail({
          code: "architecture_charter_checkpoint_answer_invalid",
          message:
            "The architecture charter checkpoint resumed without a valid answer. Expected an object with action accept, revise, or abort and optional string notes.",
          details: {
            checkpointId: found?.waitId ?? null,
            received: found?.value ?? null,
            charterPath: checkpoint.artifacts.charter.path,
            openQuestionsPath: checkpoint.artifacts.openQuestions.path,
          },
        });
      }

      if (answer.action === "abort") {
        return fail({
          code: "architecture_charter_aborted",
          message: answer.notes?.trim() || "Human aborted at the architecture charter checkpoint.",
          details: {
            checkpointId: found.waitId,
            notes: answer.notes ?? null,
            charterPath: checkpoint.artifacts.charter.path,
            openQuestionsPath: checkpoint.artifacts.openQuestions.path,
            decisionPaths: checkpoint.artifacts.decisions.map((decision) => ({
              id: decision.id,
              path: decision.document.path,
            })),
          },
        });
      }

      if (answer.action === "accept") {
        return options.nextAccepted({
          proposal: checkpoint.proposal,
          projectName: checkpoint.projectName,
          checkpointId: found.waitId,
          acceptanceNotes: answer.notes?.trim() || undefined,
          latestReview: checkpoint.latestReview,
          inventoryRef: checkpoint.inventoryRef,
          coverage: checkpoint.coverage,
        });
      }

      const notes = answer.notes?.trim() ?? "";
      if (notes.length === 0) {
        const emptyRevisions = checkpoint.emptyRevisions ?? 0;
        if (emptyRevisions >= 2) {
          return fail({
            code: "architecture_charter_revision_notes_required",
            message:
              "A third empty revision answer was received at the same human checkpoint. Revision notes are required.",
            details: {
              checkpointId: found.waitId,
              emptyRevisions,
              charterPath: checkpoint.artifacts.charter.path,
              openQuestionsPath: checkpoint.artifacts.openQuestions.path,
            },
          });
        }

        return options.nextCheckpoint({
          ...checkpoint,
          emptyRevisions: emptyRevisions + 1,
        });
      }

      await recordHumanRevision(found.waitId);

      return options.nextDraft({
        entryPoint: "human-revision",
        mode: checkpoint.mode,
        projectName: checkpoint.projectName,
        context: checkpoint.context,
        transcript: checkpoint.transcript,
        observations: checkpoint.observations,
        blockingQuestions: [],
        humanFeedback: notes,
        previousProposal: checkpoint.proposal,
        idLedger: checkpoint.idLedger,
        resolvedBlockingIds: checkpoint.resolvedBlockingIds,
        nextFollowUpNumber: checkpoint.nextFollowUpNumber,
        draftAttempt: 1,
        reviewCycle: checkpoint.reviewCycle + 1,
        inventory: checkpoint.inventory,
        inventoryRef: checkpoint.inventoryRef,
        inventorySource: checkpoint.inventorySource,
        inventoryDocument: checkpoint.inventoryDocument,
        coverage: checkpoint.coverage,
        coverageDocument: checkpoint.coverageDocument,
        recon: checkpoint.recon,
        reconDocument: checkpoint.reconDocument,
        researchResolutions: checkpoint.researchResolutions,
        compiledResearch: checkpoint.compiledResearch,
        discoveryDecision: checkpoint.discoveryDecision,
        confirmedInferences: checkpoint.confirmedInferences,
      });
    });
}
