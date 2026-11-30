import type {
  ArchitectureDecisionProposal,
  ArchitectureProposal,
  ArchitectureRevisionResult,
  DraftOpenQuestion,
} from "./schemas.js";

const DECISION_ID_PATTERN = /^ARCH-(\d{3,})$/;
const QUESTION_ID_PATTERN = /^ARCH-Q-(\d{3,})$/;

export function formatDecisionId(sequence: number): string {
  assertSequence(sequence);
  return `ARCH-${String(sequence).padStart(3, "0")}`;
}

export function formatQuestionId(sequence: number): string {
  assertSequence(sequence);
  return `ARCH-Q-${String(sequence).padStart(3, "0")}`;
}

export function isDecisionId(value: string): boolean {
  return DECISION_ID_PATTERN.test(value);
}

export function isQuestionId(value: string): boolean {
  return QUESTION_ID_PATTERN.test(value);
}

export function nextDecisionId(usedIds: readonly string[]): string {
  return formatDecisionId(maxIdSequence(usedIds, DECISION_ID_PATTERN) + 1);
}

export function nextQuestionId(usedIds: readonly string[]): string {
  return formatQuestionId(maxIdSequence(usedIds, QUESTION_ID_PATTERN) + 1);
}

export interface ArchitectureIdLedger extends Record<string, unknown> {
  readonly usedDecisionIds: readonly string[];
  readonly retiredDecisionIds: readonly string[];
  readonly usedQuestionIds: readonly string[];
  readonly retiredQuestionIds: readonly string[];
}

export function emptyIdLedger(): ArchitectureIdLedger {
  return {
    usedDecisionIds: [],
    retiredDecisionIds: [],
    usedQuestionIds: [],
    retiredQuestionIds: [],
  };
}

export interface IdLedgerAdvanceResult extends Record<string, unknown> {
  readonly ledger: ArchitectureIdLedger;
  readonly diagnostics: readonly string[];
}

/**
 * Advances the run's id ledger. Ids that disappear from a revision are retired
 * and can never be reused; a later revision that reintroduces one is a contract
 * violation, not a new id.
 */
export function advanceIdLedger(
  previous: ArchitectureIdLedger,
  proposal: ArchitectureProposal,
): IdLedgerAdvanceResult {
  const currentDecisionIds = proposal.decisions.map((decision) => decision.id);
  const currentQuestionIds = proposal.openQuestions.map((question) => question.id);
  const diagnostics: string[] = [];

  collectIdDiagnostics({
    kind: "decision",
    currentIds: currentDecisionIds,
    usedIds: previous.usedDecisionIds,
    retiredIds: previous.retiredDecisionIds,
    isValid: isDecisionId,
    diagnostics,
  });
  collectIdDiagnostics({
    kind: "question",
    currentIds: currentQuestionIds,
    usedIds: previous.usedQuestionIds,
    retiredIds: previous.retiredQuestionIds,
    isValid: isQuestionId,
    diagnostics,
  });

  const newlyRetiredDecisionIds = previous.usedDecisionIds.filter(
    (id) => !currentDecisionIds.includes(id),
  );
  const newlyRetiredQuestionIds = previous.usedQuestionIds.filter(
    (id) => !currentQuestionIds.includes(id),
  );

  return {
    ledger: {
      usedDecisionIds: sortedUnique([...previous.usedDecisionIds, ...currentDecisionIds]),
      retiredDecisionIds: sortedUnique([
        ...previous.retiredDecisionIds,
        ...newlyRetiredDecisionIds,
      ]),
      usedQuestionIds: sortedUnique([...previous.usedQuestionIds, ...currentQuestionIds]),
      retiredQuestionIds: sortedUnique([
        ...previous.retiredQuestionIds,
        ...newlyRetiredQuestionIds,
      ]),
    },
    diagnostics,
  };
}

export function unresolvedBlockingQuestions(
  proposal: ArchitectureProposal,
): readonly DraftOpenQuestion[] {
  return proposal.openQuestions.filter(
    (question) => question.blocksAcceptance && !hasText(question.resolution),
  );
}

export function unresolvedBlockingQuestionIds(proposal: ArchitectureProposal): readonly string[] {
  return unresolvedBlockingQuestions(proposal).map((question) => question.id);
}

export function isProposalPassable(proposal: ArchitectureProposal): boolean {
  return unresolvedBlockingQuestionIds(proposal).length === 0;
}

export function findQuestion(
  proposal: ArchitectureProposal,
  id: string,
): DraftOpenQuestion | undefined {
  return proposal.openQuestions.find((question) => question.id === id);
}

export function findDecision(
  proposal: ArchitectureProposal,
  id: string,
): ArchitectureDecisionProposal | undefined {
  return proposal.decisions.find((decision) => decision.id === id);
}

export interface ProposalValidationOptions extends Record<string, unknown> {
  /** Questions that were blocking in the immediately preceding revision. */
  readonly previouslyBlockingIds?: readonly string[];
  /** Questions that were resolved earlier in this run and must not regress. */
  readonly resolvedBlockingIds?: readonly string[];
}

/**
 * Structural and blocking invariants shared by drafting and review routing.
 * Empty diagnostics mean the proposal is structurally sound; passability is a
 * separate question (`isProposalPassable`).
 */
export function validateProposal(
  proposal: ArchitectureProposal,
  options: ProposalValidationOptions = {},
): readonly string[] {
  const diagnostics: string[] = [];
  const decisionIds = new Set<string>();
  const questionIds = new Set<string>();
  const knownDecisionIds = new Set(proposal.decisions.map((decision) => decision.id));

  for (const decision of proposal.decisions) {
    if (!isDecisionId(decision.id)) {
      diagnostics.push(`decision id ${decision.id} does not match ARCH-001 style`);
    }
    if (decisionIds.has(decision.id)) {
      diagnostics.push(`decision id ${decision.id} appears more than once`);
    }
    decisionIds.add(decision.id);
  }

  for (const question of proposal.openQuestions) {
    if (!isQuestionId(question.id)) {
      diagnostics.push(`open-question id ${question.id} does not match ARCH-Q-001 style`);
    }
    if (questionIds.has(question.id)) {
      diagnostics.push(`open-question id ${question.id} appears more than once`);
    }
    questionIds.add(question.id);

    if (question.blocksAcceptance && hasText(question.resolution)) {
      diagnostics.push(
        `blocking question ${question.id} carries a resolution; a blocking item must be resolved or remain blocking`,
      );
    }
    if (
      options.previouslyBlockingIds?.includes(question.id) &&
      !question.blocksAcceptance &&
      !hasText(question.resolution)
    ) {
      diagnostics.push(
        `question ${question.id} became non-blocking without a resolution explaining why`,
      );
    }
    if (options.resolvedBlockingIds?.includes(question.id) && question.blocksAcceptance) {
      diagnostics.push(
        `resolved question ${question.id} was reintroduced as blocking to obtain another review reset`,
      );
    }
    for (const relatedId of question.relatedDecisionIds) {
      if (!knownDecisionIds.has(relatedId)) {
        diagnostics.push(
          `open question ${question.id} references unknown decision id ${relatedId}`,
        );
      }
    }
  }

  for (const id of options.previouslyBlockingIds ?? []) {
    if (!questionIds.has(id)) {
      diagnostics.push(
        `previously blocking question ${id} disappeared without a recorded resolution`,
      );
    }
  }

  for (const relatedId of proposal.charter.relatedDecisionIds) {
    if (!knownDecisionIds.has(relatedId)) {
      diagnostics.push(`charter references unknown decision id ${relatedId}`);
    }
  }
  for (const boundary of proposal.charter.boundaries) {
    for (const relatedId of boundary.relatedDecisionIds) {
      if (!knownDecisionIds.has(relatedId)) {
        diagnostics.push(`boundary ${boundary.name} references unknown decision id ${relatedId}`);
      }
    }
  }

  return diagnostics;
}

export interface RevisionRoutingValidation extends Record<string, unknown> {
  readonly valid: boolean;
  readonly invalidBlockingQuestionIds: readonly string[];
  readonly unresolvedBlockingIds: readonly string[];
  readonly diagnostics: readonly string[];
}

/**
 * Validates the structured routing edge returned by every draft entry point:
 * initial draft, reviewer-driven revision, post-follow-up redraft, and
 * human-revision redraft. The router never infers this edge from prose.
 *
 * Unresolved `blocksAcceptance: true` questions are allowed with
 * `needsUserInput: false`: they proceed to independent review, which rejects
 * them deterministically and routes back into the normal bounded revision
 * path. Only the routing edge itself (the `blockingQuestionIds` contract) is
 * validated here.
 */
export function validateRevisionRouting(
  result: ArchitectureRevisionResult,
  options: ProposalValidationOptions = {},
): RevisionRoutingValidation {
  const diagnostics = [...validateProposal(result.proposal, options)];
  const unresolvedBlockingIds = unresolvedBlockingQuestionIds(result.proposal);
  const invalidBlockingQuestionIds = new Set<string>();

  if (result.needsUserInput) {
    if (result.blockingQuestionIds.length === 0) {
      diagnostics.push("needsUserInput is true but blockingQuestionIds is empty");
    }

    const seenIds = new Set<string>();
    for (const id of result.blockingQuestionIds) {
      if (seenIds.has(id)) {
        invalidBlockingQuestionIds.add(id);
        diagnostics.push(`blockingQuestionIds contains duplicate id ${id}`);
        continue;
      }
      seenIds.add(id);

      const question = findQuestion(result.proposal, id);
      if (!question) {
        invalidBlockingQuestionIds.add(id);
        diagnostics.push(`blockingQuestionIds references unknown question id ${id}`);
        continue;
      }
      if (!question.blocksAcceptance) {
        invalidBlockingQuestionIds.add(id);
        diagnostics.push(`blockingQuestionIds references non-blocking question id ${id}`);
      }
      if (hasText(question.resolution)) {
        invalidBlockingQuestionIds.add(id);
        diagnostics.push(`blockingQuestionIds references resolved question id ${id}`);
      }
      if (options.resolvedBlockingIds?.includes(id)) {
        invalidBlockingQuestionIds.add(id);
        diagnostics.push(`blockingQuestionIds reintroduces resolved question id ${id}`);
      }
    }
  } else {
    for (const id of result.blockingQuestionIds) {
      invalidBlockingQuestionIds.add(id);
      diagnostics.push(`needsUserInput is false but blockingQuestionIds contains ${id}`);
    }
  }

  return {
    valid: diagnostics.length === 0,
    invalidBlockingQuestionIds: sortedUnique([...invalidBlockingQuestionIds]),
    unresolvedBlockingIds,
    diagnostics,
  };
}

export function sortDecisions(
  decisions: readonly ArchitectureDecisionProposal[],
): readonly ArchitectureDecisionProposal[] {
  return [...decisions].sort((left, right) => compareIds(left.id, right.id));
}

export function sortQuestions(
  questions: readonly DraftOpenQuestion[],
): readonly DraftOpenQuestion[] {
  return [...questions].sort((left, right) => compareIds(left.id, right.id));
}

export function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareIds);
}

function collectIdDiagnostics(options: {
  readonly kind: "decision" | "question";
  readonly currentIds: readonly string[];
  readonly usedIds: readonly string[];
  readonly retiredIds: readonly string[];
  readonly isValid: (value: string) => boolean;
  readonly diagnostics: string[];
}): void {
  for (const id of options.currentIds) {
    if (!options.isValid(id)) {
      options.diagnostics.push(
        `${options.kind} id ${id} does not match the expected ${options.kind} id format`,
      );
    }
    if (options.retiredIds.includes(id)) {
      options.diagnostics.push(
        `${options.kind} id ${id} was removed in an earlier revision and cannot be reused`,
      );
    }
  }
}

function maxIdSequence(ids: readonly string[], pattern: RegExp): number {
  let max = 0;
  for (const id of ids) {
    const match = pattern.exec(id);
    if (!match) {
      continue;
    }
    const sequence = Number.parseInt(match[1] ?? "0", 10);
    if (Number.isFinite(sequence) && sequence > max) {
      max = sequence;
    }
  }
  return max;
}

function compareIds(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function hasText(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function assertSequence(sequence: number): void {
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new Error(`id sequence must be a positive integer, received ${sequence}`);
  }
}
