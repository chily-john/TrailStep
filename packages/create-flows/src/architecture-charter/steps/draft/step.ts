import { type ContinuationResult, fail, type StepFactory, step } from "@trailstep/authoring";
import { advanceIdLedger, sortedUnique, validateRevisionRouting } from "../../shared/proposal.js";
import {
  type ArchitectureRevisionResult,
  architectureRevisionResult,
} from "../../shared/schemas.js";
import { persistDraftRevision } from "../../shared/state.js";
import type { DraftStepInput, RenderProposalInput } from "../../shared/step-io.types.js";
import { validateCoverageReferences } from "../inventory/references.js";
import { draftPrompt } from "./prompt.js";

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

      const coverageRefs = validateCoverageReferences(output.proposal, input.inventory);
      if (!coverageRefs.valid) {
        if (input.coverageCorrection) {
          return fail({
            code: "architecture_charter_coverage_invalid",
            message:
              "Draft revision still names an unresolved ruleRef or manifestGroup after the one bounded correction re-prompt.",
            details: {
              invalidRuleRefs: coverageRefs.invalidRuleRefs,
              invalidManifestGroups: coverageRefs.invalidManifestGroups,
              diagnostics: coverageRefs.diagnostics,
              entryPoint: input.entryPoint,
              originalDiagnostics: input.coverageCorrection.diagnostics,
            },
          });
        }

        return options.nextDraft({
          ...input,
          coverageCorrection: {
            invalidRuleRefs: coverageRefs.invalidRuleRefs,
            invalidManifestGroups: coverageRefs.invalidManifestGroups,
            diagnostics: coverageRefs.diagnostics,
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
        coverageCorrection: undefined,
        revision: output,
        idLedger: ledger.ledger,
        resolvedBlockingIds,
      });
    });
}
