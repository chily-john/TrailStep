import type {
  ArchitectureCandidateQuestion,
  ArchitectureCompiledResearch,
  ArchitectureDiscoveryDecision,
  ArchitectureReconResult,
  ArchitectureResearchContradiction,
  ArchitectureResearchResult,
  CoverageCell,
  DraftOpenQuestion,
} from "../shared/schemas.js";

export interface CompileResearchOptions extends Record<string, unknown> {
  readonly recon: ArchitectureReconResult;
  readonly research: readonly ArchitectureResearchResult[];
  readonly coverage: readonly CoverageCell[];
  readonly context?: string;
  /**
   * Fan-out branches that did not produce an answer. A blocking evidence
   * question listed here is never silently dropped: it becomes a human
   * confirmation question so the run cannot "skip" past an unanswered
   * blocker.
   */
  readonly researchFailures?: readonly ArchitectureResearchFailure[];
}

export interface ArchitectureResearchFailure extends Record<string, unknown> {
  readonly questionId: string;
  readonly code?: string;
  readonly message: string;
}

/** What a research fan-out settled into: usable answers plus branch failures. */
export interface ResearchSettlement extends Record<string, unknown> {
  readonly results: readonly ArchitectureResearchResult[];
  readonly failures: readonly ArchitectureResearchFailure[];
}

/**
 * Deterministic fan-in for the brownfield research fan-out.
 *
 * - Identical answers for one question are deduped.
 * - Conflicting answers or bases become a contradiction and a human question;
 *   nothing is silently chosen.
 * - `resolutionBasis: "inference"` never becomes a fact. It becomes a
 *   confirmation question the interactive session must put to the human.
 * - Unanswered human questions stay unresolved. Unanswered evidence questions
 *   stay open rather than being invented.
 * - A blocking evidence question whose research branch failed becomes a human
 *   confirmation question: a failed branch is never assumed resolved, so the
 *   run cannot skip past it.
 */
export function compileResearch(options: CompileResearchOptions): ArchitectureCompiledResearch {
  const questionsById = new Map(options.recon.questions.map((question) => [question.id, question]));
  const resultsByQuestion = new Map<string, ArchitectureResearchResult[]>();
  const contradictions: ArchitectureResearchContradiction[] = [];

  for (const result of options.research) {
    if (!questionsById.has(result.questionId)) {
      contradictions.push({
        questionId: result.questionId,
        resolutions: [result.proposedResolution],
        reason: "Research answered a question reconnaissance did not raise.",
      });
      continue;
    }
    const existing = resultsByQuestion.get(result.questionId) ?? [];
    existing.push(result);
    resultsByQuestion.set(result.questionId, existing);
  }

  const resolutions: ArchitectureResearchResult[] = [];
  const confirmationQuestions: ArchitectureCandidateQuestion[] = [];
  const resolvedIds = new Set<string>();
  const confirmationIds = new Set<string>();
  const contradictedIds = new Set<string>();

  for (const [questionId, results] of resultsByQuestion) {
    const question = questionsById.get(questionId);
    if (question === undefined) {
      continue;
    }

    const uniqueResolutions = unique(results.map((result) => result.proposedResolution));
    const uniqueBases = unique(results.map((result) => result.resolutionBasis));
    if (uniqueResolutions.length > 1 || uniqueBases.length > 1) {
      contradictedIds.add(questionId);
      contradictions.push({
        questionId,
        resolutions: uniqueResolutions,
        reason:
          uniqueBases.length > 1
            ? "Research branches disagree on whether the answer is evidence or inference."
            : "Research branches returned different resolutions for the same question.",
      });
      confirmationQuestions.push(
        humanQuestion(
          question,
          "Repository research returned contradictory answers; the product owner must resolve the conflict.",
          results.flatMap((result) => result.evidenceRefs),
        ),
      );
      confirmationIds.add(questionId);
      continue;
    }

    const chosen = results[0];
    if (chosen === undefined) {
      continue;
    }
    const evidenceRefs = unique(results.flatMap((result) => result.evidenceRefs));
    const normalized: ArchitectureResearchResult = {
      ...chosen,
      evidenceRefs,
    };

    if (chosen.resolutionBasis === "inference") {
      confirmationQuestions.push(
        humanQuestion(
          question,
          "The repository evidence supports an inferred answer, not a stated product decision. Present it to the product owner for confirmation or correction.",
          evidenceRefs,
          chosen,
        ),
      );
      confirmationIds.add(questionId);
      continue;
    }

    resolutions.push(normalized);
    resolvedIds.add(questionId);
  }

  // Failed research still never becomes a fact. A blocking evidence question
  // whose branch failed (rate limit, provider error, unreadable answer) is
  // exactly the question the interactive session exists for, so route it there
  // instead of losing the whole fan-out or letting compile imply it resolved.
  const failureByQuestionId = new Map(
    (options.researchFailures ?? []).map((failure) => [failure.questionId, failure]),
  );
  for (const question of options.recon.questions) {
    if (!question.blocksAcceptance || question.answerability !== "evidence") {
      continue;
    }
    if (
      resolvedIds.has(question.id) ||
      confirmationIds.has(question.id) ||
      contradictedIds.has(question.id)
    ) {
      continue;
    }
    const failure = failureByQuestionId.get(question.id);
    confirmationQuestions.push(
      humanQuestion(
        question,
        failure === undefined
          ? "No repository research answer was recorded for this blocking question; confirm or defer it with the product owner."
          : `Repository research for this blocking question did not complete (${failure.message}); resolve it with the product owner instead of assuming the answer.`,
        [],
      ),
    );
    confirmationIds.add(question.id);
  }

  const unresolvedQuestions = options.recon.questions.filter(
    (question) =>
      !resolvedIds.has(question.id) &&
      !confirmationIds.has(question.id) &&
      !contradictedIds.has(question.id),
  );

  const humanQuestionIds = unique([
    ...unresolvedQuestions
      .filter((question) => question.answerability === "human")
      .map((question) => question.id),
    ...confirmationQuestions.map((question) => question.id),
  ]).sort();

  const discoveryDecision = decideDiscovery({
    humanQuestionIds,
    coverage: options.coverage,
    context: options.context,
  });

  return {
    resolutions,
    contradictions,
    unresolvedQuestions,
    confirmationQuestions,
    discoveryDecision,
  };
}

export interface DecideDiscoveryInput extends Record<string, unknown> {
  readonly humanQuestionIds: readonly string[];
  readonly coverage: readonly CoverageCell[];
  readonly context?: string;
}

/**
 * The interactive session is conditional, never automatic:
 * - human-only questions keep it,
 * - a missing product frame keeps it,
 * - an incomplete evidence ledger keeps it,
 * - otherwise it is skipped and the run goes straight to drafting.
 */
export function decideDiscovery(input: DecideDiscoveryInput): ArchitectureDiscoveryDecision {
  if (input.humanQuestionIds.length > 0) {
    return {
      route: "run",
      reason: `Human-only questions remain: ${input.humanQuestionIds.join(", ")}.`,
    };
  }

  if (!hasCoveredRepositorySource(input.coverage)) {
    return {
      route: "run",
      reason:
        "Reconnaissance has not covered a repository source yet; the interactive session completes the evidence ledger before drafting.",
    };
  }

  if (input.context === undefined || input.context.trim().length === 0) {
    return {
      route: "run",
      reason:
        "No product context was supplied; without a product frame the interactive session must establish direction and scope before drafting.",
    };
  }

  return {
    route: "skip",
    reason:
      "All blocking questions were resolved from repository evidence and a product context is present.",
  };
}

export function hasCoveredRepositorySource(coverage: readonly CoverageCell[]): boolean {
  return coverage.some((cell) => cell.source !== "source" && cell.status === "covered");
}

/** Converts a recon candidate into the draft's open-question shape. */
export function candidateToOpenQuestion(
  question: ArchitectureCandidateQuestion,
  resolution?: ArchitectureResearchResult,
): DraftOpenQuestion {
  return {
    id: question.id,
    kind: "question",
    text: question.text,
    consequence: question.consequence,
    blocksAcceptance: resolution === undefined ? question.blocksAcceptance : false,
    relatedDecisionIds: [],
    answerability: question.answerability,
    ...(question.evidenceGap === undefined ? {} : { evidenceGap: question.evidenceGap }),
    ...(resolution === undefined
      ? {}
      : {
          resolution: resolution.proposedResolution,
          resolutionBasis: resolution.resolutionBasis,
          evidenceRefs: resolution.evidenceRefs,
        }),
  };
}

function humanQuestion(
  question: ArchitectureCandidateQuestion,
  evidenceGap: string,
  evidenceRefs: readonly string[],
  inferred?: ArchitectureResearchResult,
): ArchitectureCandidateQuestion {
  return {
    ...question,
    answerability: "human",
    blocksAcceptance: true,
    evidenceGap,
    evidenceRefs: unique([...(question.evidenceRefs ?? []), ...evidenceRefs]),
    ...(inferred === undefined
      ? {}
      : {
          proposedResolution: inferred.proposedResolution,
          resolutionBasis: inferred.resolutionBasis,
        }),
  };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
