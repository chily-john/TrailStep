import {
  type ContinuationResult,
  type Document,
  document,
  parallel,
  type StepFactory,
  step,
} from "@trailstep/authoring";

import type { ArchitectureInventory } from "../inventory/types.js";
import {
  type CompileResearchInput,
  createResearchStep,
  readResearchResults,
  researchBranchId,
} from "../research/step.js";
import {
  type ArchitectureCandidateQuestion,
  type ArchitectureReconResult,
  architectureReconResult,
  type CoverageCell,
} from "../shared/schemas.js";
import { reconPrompt } from "./prompt.js";

export interface ReconStepInput extends Record<string, unknown> {
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage: readonly CoverageCell[];
  readonly coverageDocument?: Document;
}

export interface ReconStepOptions extends Record<string, unknown> {
  readonly nextCompile: (input: CompileResearchInput) => ContinuationResult;
}

interface JoinedResearch extends Record<string, unknown> {
  readonly status: string;
  readonly branches: Record<string, unknown>;
}

const researchStep = createResearchStep();

/**
 * Brownfield evidence pass. It is deliberately non-interactive: it never asks
 * the human anything, so the only human touchpoints left are the conditional
 * interactive session and the single consolidated checkpoint.
 */
export function createReconStep(
  options: ReconStepOptions,
): StepFactory<ReconStepInput, ArchitectureReconResult> {
  return step({ id: "recon" })
    .prompt(reconPrompt, {
      agent: "architect",
      mode: "working",
      output: architectureReconResult,
    })
    .do(
      async (
        output: ArchitectureReconResult,
        input: ReconStepInput,
      ): Promise<ContinuationResult> => {
        const reconDocument = await document(`${JSON.stringify(output, null, 2)}\n`);
        const researchQuestions = researchableQuestions(output.questions);
        const compileInput = {
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          inventory: input.inventory,
          inventoryRef: input.inventoryRef,
          inventorySource: input.inventorySource,
          inventoryDocument: input.inventoryDocument,
          coverage: input.coverage,
          coverageDocument: input.coverageDocument,
          recon: output,
          reconDocument,
        } satisfies Omit<CompileResearchInput, "research">;

        if (researchQuestions.length === 0) {
          return options.nextCompile({ ...compileInput, research: [] });
        }

        const branches = researchQuestions.map((question) =>
          researchStep(
            {
              question,
              mode: "brownfield",
              projectName: input.projectName,
              context: input.context,
              inventory: input.inventory,
              inventoryRef: input.inventoryRef,
              inventoryDocument: input.inventoryDocument,
              coverage: input.coverage,
              recon: output,
            },
            { branchId: researchBranchId(question.id) },
          ),
        );

        // One branch per blocking evidence-answerable question: the fan-out
        // width follows the question count (no fixed concurrency cap).
        // `all-settled` keeps the successful siblings usable when one branch
        // hits a provider limit or dies, so compile can still run and route
        // only the unresolved question to the human instead of discarding the
        // whole evidence pass.
        return parallel<JoinedResearch>(branches, { failurePolicy: "all-settled" }).post(
          (joined) => {
            const settlement = readResearchResults(joined.branches, researchQuestions);
            return options.nextCompile({
              ...compileInput,
              research: settlement.results,
              ...(settlement.failures.length === 0
                ? {}
                : { researchFailures: settlement.failures }),
            });
          },
        );
      },
    );
}

/**
 * The research predicate: blocking AND evidence-answerable. Non-blocking
 * questions, human-only questions, and everything greenfield are excluded by
 * construction because this step only exists on the brownfield path.
 */
export function researchableQuestions(
  questions: readonly ArchitectureCandidateQuestion[],
): readonly ArchitectureCandidateQuestion[] {
  const seen = new Set<string>();
  return questions.filter((question) => {
    if (seen.has(question.id)) {
      return false;
    }
    seen.add(question.id);
    return question.blocksAcceptance && question.answerability === "evidence";
  });
}
