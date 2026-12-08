import {
  type ContinuationResult,
  type Document,
  document,
  done,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../discover/step.js";
import type { DraftStepInput } from "../draft/step.js";
import {
  type ArchitectureInventory,
  mergeCoverage,
  renderCoverageMatrix,
} from "../inventory/types.js";
import { renderDiscoveryReport, renderTranscript } from "../shared/render.js";
import {
  type ArchitectureCandidateQuestion,
  type ArchitectureCompiledResearch,
  type ArchitectureDiscoveryDecision,
  type ArchitectureInferenceConfirmation,
  type ArchitectureReconResult,
  type ArchitectureResearchResult,
  architectureResearchResult,
  type CoverageCell,
  type DiscoveryResult,
} from "../shared/schemas.js";
import {
  ARCHITECTURE_CHARTER_STATE_KEYS,
  recordDiscoveryEvidence,
  recordInitialReviewCycle,
} from "../shared/state.js";
import type { ArchitectureResearchFailure, ResearchSettlement } from "./compile.js";
import { candidateToOpenQuestion, compileResearch } from "./compile.js";
import { researchPrompt } from "./prompt.js";

export interface ResearchBranchInput extends Record<string, unknown> {
  readonly question: ArchitectureCandidateQuestion;
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory?: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventoryDocument?: Document;
  readonly coverage?: readonly CoverageCell[];
  readonly recon: ArchitectureReconResult;
}

export interface CompileResearchInput extends Record<string, unknown> {
  readonly mode: "brownfield";
  readonly projectName?: string;
  readonly context?: string;
  readonly inventory: ArchitectureInventory;
  readonly inventoryRef?: string;
  readonly inventorySource?: "script" | "cache" | "fallback";
  readonly inventoryDocument?: Document;
  readonly coverage: readonly CoverageCell[];
  readonly coverageDocument?: Document;
  readonly recon: ArchitectureReconResult;
  readonly reconDocument: Document;
  readonly research: readonly ArchitectureResearchResult[];
  /** Branches that failed; each names the blocking question it owed an answer. */
  readonly researchFailures?: readonly ArchitectureResearchFailure[];
}

export interface CompileResearchStepOptions extends Record<string, unknown> {
  readonly nextDiscover: (input: DiscoveryStepInput) => ContinuationResult;
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
}

export function createResearchStep(): StepFactory<ResearchBranchInput, ArchitectureResearchResult> {
  return step({ id: "research-question" })
    .prompt(researchPrompt, {
      agent: "architect",
      mode: "working",
      output: architectureResearchResult,
    })
    .do((output: ArchitectureResearchResult) => done(output));
}

export function createCompileResearchStep(
  options: CompileResearchStepOptions,
): StepFactory<CompileResearchInput, CompileResearchInput> {
  return step({ id: "compile-research" }).do(
    async (input: CompileResearchInput): Promise<ContinuationResult> => {
      const mergedCoverage =
        input.recon.coverage === undefined || input.recon.coverage.length === 0
          ? input.coverage
          : mergeCoverage(input.coverage, input.recon.coverage).cells;
      const coverageDocument = await document(
        renderCoverageMatrix(mergedCoverage, { inventoryPath: input.inventoryRef }),
      );

      const compiled = compileResearch({
        recon: input.recon,
        research: input.research,
        coverage: mergedCoverage,
        ...(input.context === undefined ? {} : { context: input.context }),
        ...(input.researchFailures === undefined
          ? {}
          : { researchFailures: input.researchFailures }),
      });

      await state.set(
        ARCHITECTURE_CHARTER_STATE_KEYS.discoveryDecision,
        compiled.discoveryDecision,
      );
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.recon, input.recon);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.research, compiled);

      if (compiled.discoveryDecision.route === "run") {
        return options.nextDiscover({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          blockingQuestions: [],
          followUpNumber: 0,
          inventory: input.inventory,
          inventoryRef: input.inventoryRef,
          inventorySource: input.inventorySource,
          inventoryDocument: input.inventoryDocument,
          coverage: mergedCoverage,
          coverageDocument,
          recon: input.recon,
          reconDocument: input.reconDocument,
          compiledResearch: compiled,
          researchResolutions: compiled.resolutions,
          discoveryDecision: compiled.discoveryDecision,
        });
      }

      const evidenceOnly = evidenceOnlyDiscovery({
        input,
        compiled,
        coverage: mergedCoverage,
        decision: compiled.discoveryDecision,
      });
      const report = await document(
        renderDiscoveryReport({
          mode: input.mode,
          projectName: input.projectName,
          context: input.context,
          terminalRoute: "completed",
          observations: evidenceOnly.discovery.observations,
          openQuestions: evidenceOnly.discovery.openQuestions,
          followUpNumber: 0,
          discoveryLabel: "evidence-only reconnaissance (interactive session skipped)",
          sessionReason: compiled.discoveryDecision.reason,
        }),
      );
      const transcript = await document(renderTranscript(evidenceOnly.transcript));
      await recordDiscoveryEvidence({
        discovery: evidenceOnly.discovery,
        artifacts: { report, transcript },
      });
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.mode, input.mode);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.projectName, input.projectName ?? null);
      await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.context, input.context ?? null);
      await recordInitialReviewCycle();
      return options.nextDraft({
        entryPoint: "initial",
        mode: input.mode,
        projectName: input.projectName,
        context: input.context,
        transcript: evidenceOnly.transcript,
        observations: input.recon.observations,
        blockingQuestions: [],
        idLedger: {
          usedDecisionIds: [],
          retiredDecisionIds: [],
          usedQuestionIds: [],
          retiredQuestionIds: [],
        },
        resolvedBlockingIds: [],
        nextFollowUpNumber: 1,
        draftAttempt: 1,
        reviewCycle: 1,
        inventory: input.inventory,
        inventoryRef: input.inventoryRef,
        inventorySource: input.inventorySource,
        inventoryDocument: input.inventoryDocument,
        coverage: mergedCoverage,
        coverageDocument,
        recon: input.recon,
        reconDocument: input.reconDocument,
        researchResolutions: compiled.resolutions,
        compiledResearch: compiled,
        discoveryDecision: compiled.discoveryDecision,
        confirmedInferences: [],
      });
    },
  );
}

export function readResearchResults(
  branches: Readonly<Record<string, unknown>>,
  questions: readonly ArchitectureCandidateQuestion[],
): ResearchSettlement {
  const results: ArchitectureResearchResult[] = [];
  const failures: ArchitectureResearchFailure[] = [];
  // Resolve the branch id back to its question through the questions that were
  // fanned out, so a failure is attributed to the recon question verbatim
  // (never re-cased or guessed from the id spelling).
  const questionIdByBranch = new Map(
    questions.map((question) => [researchBranchId(question.id), question.id]),
  );
  for (const [branchId, settlement] of Object.entries(branches)) {
    const questionId = questionIdByBranch.get(branchId) ?? branchId;
    const record = asRecord(settlement);
    // `all-settled` joins wrap every branch as `{ status, output | failure }`;
    // a plain output is also accepted so a `fail-fast` join keeps working.
    const failed = record?.status === "failed";
    const output = failed ? undefined : (record?.output ?? settlement);
    if (failed) {
      const failure = asRecord(record?.failure);
      failures.push({
        questionId,
        ...(typeof failure?.code === "string" ? { code: failure.code } : {}),
        message:
          typeof failure?.message === "string"
            ? failure.message
            : typeof record?.message === "string"
              ? record.message
              : "The research branch failed without a recorded reason.",
      });
      continue;
    }
    if (isResearchResult(output)) {
      results.push(output);
      continue;
    }
    failures.push({
      questionId,
      code: "research_output_invalid",
      message: "The research branch settled without a usable evidence answer.",
    });
  }
  return { results, failures };
}

/** The branch id a research question is dispatched under. */
export function researchBranchId(questionId: string): string {
  return `research-${questionId.toLowerCase()}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function isResearchResult(value: unknown): value is ArchitectureResearchResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<ArchitectureResearchResult>;
  return (
    typeof candidate.questionId === "string" &&
    typeof candidate.proposedResolution === "string" &&
    (candidate.resolutionBasis === "evidence" || candidate.resolutionBasis === "inference") &&
    Array.isArray(candidate.evidenceRefs)
  );
}

interface EvidenceOnlyDiscovery extends Record<string, unknown> {
  readonly discovery: DiscoveryResult;
  readonly transcript: string;
}

/**
 * When the interactive session is skipped, the run still needs durable
 * discovery evidence for the accepted artifact set. This builds that record
 * from reconnaissance and research alone; it never fabricates a human turn.
 */
function evidenceOnlyDiscovery(options: {
  readonly input: CompileResearchInput;
  readonly compiled: ArchitectureCompiledResearch;
  readonly coverage: readonly CoverageCell[];
  readonly decision: ArchitectureDiscoveryDecision;
}): EvidenceOnlyDiscovery {
  const resolutionByQuestion = new Map(
    options.compiled.resolutions.map((resolution) => [resolution.questionId, resolution]),
  );
  const openQuestions = options.input.recon.questions.map((question) =>
    candidateToOpenQuestion(question, resolutionByQuestion.get(question.id)),
  );
  const transcript = [
    "[session] Interactive discovery was skipped.",
    `[reason] ${options.decision.reason}`,
    `[recon] ${options.input.recon.observations.length} evidence-linked observation(s); ${options.input.recon.questions.length} candidate question(s).`,
    ...options.compiled.resolutions.map(
      (resolution) =>
        `[resolved] ${resolution.questionId}: ${resolution.proposedResolution} (basis: ${resolution.resolutionBasis}; evidence: ${resolution.evidenceRefs.join(", ")})`,
    ),
    ...options.compiled.unresolvedQuestions.map(
      (question) =>
        `[open] ${question.id}: ${question.text} (answerability: ${question.answerability})`,
    ),
  ].join("\n");

  return {
    transcript,
    discovery: {
      terminalRoute: "completed",
      transcript,
      observations: options.input.recon.observations,
      openQuestions,
      coverage: options.coverage,
      confirmedInferences: [] satisfies readonly ArchitectureInferenceConfirmation[],
    },
  };
}
