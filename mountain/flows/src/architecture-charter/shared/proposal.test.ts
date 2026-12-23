import { describe, expect, it } from "vitest";

import { baseProposal } from "../../../test/fixtures/architecture-charter/fixtures.js";
import {
  advanceIdLedger,
  emptyIdLedger,
  formatDecisionId,
  formatQuestionId,
  isDecisionId,
  isProposalPassable,
  isQuestionId,
  nextDecisionId,
  nextQuestionId,
  unresolvedBlockingQuestionIds,
  validateProposal,
  validateRevisionRouting,
} from "./proposal.js";
import type { ArchitectureProposal, DraftOpenQuestion } from "./schemas.js";

function question(overrides: Partial<DraftOpenQuestion> = {}): DraftOpenQuestion {
  return {
    id: "ARCH-Q-001",
    kind: "question",
    text: "Does a task need to survive a host restart?",
    consequence: "Changes the durability guarantee and the storage boundary.",
    blocksAcceptance: true,
    relatedDecisionIds: [],
    ...overrides,
  };
}

function proposalWithQuestions(questions: readonly DraftOpenQuestion[]): ArchitectureProposal {
  return { ...baseProposal(), openQuestions: questions };
}

describe("architecture charter ids", () => {
  it("formats ARCH-001 style decision and question ids", () => {
    expect(formatDecisionId(1)).toBe("ARCH-001");
    expect(formatDecisionId(42)).toBe("ARCH-042");
    expect(formatDecisionId(1234)).toBe("ARCH-1234");
    expect(formatQuestionId(1)).toBe("ARCH-Q-001");
    expect(isDecisionId("ARCH-001")).toBe(true);
    expect(isDecisionId("ARCH-Q-001")).toBe(false);
    expect(isQuestionId("ARCH-Q-001")).toBe(true);
    expect(isQuestionId("ARCH-001")).toBe(false);
  });

  it("allocates the next id above every used id", () => {
    expect(nextDecisionId([])).toBe("ARCH-001");
    expect(nextDecisionId(["ARCH-001", "ARCH-004"])).toBe("ARCH-005");
    expect(nextQuestionId([])).toBe("ARCH-Q-001");
    expect(nextQuestionId(["ARCH-Q-002", "ARCH-Q-009"])).toBe("ARCH-Q-010");
  });

  it("retires removed ids and rejects their reuse", () => {
    const first = advanceIdLedger(emptyIdLedger(), baseProposal());
    expect(first.diagnostics).toEqual([]);
    expect(first.ledger.usedDecisionIds).toEqual(["ARCH-001"]);

    const withoutDecision: ArchitectureProposal = { ...baseProposal(), decisions: [] };
    const second = advanceIdLedger(first.ledger, withoutDecision);
    expect(second.diagnostics).toEqual([]);
    expect(second.ledger.retiredDecisionIds).toEqual(["ARCH-001"]);

    const reused = advanceIdLedger(second.ledger, baseProposal());
    expect(reused.diagnostics).toEqual([
      "decision id ARCH-001 was removed in an earlier revision and cannot be reused",
    ]);
  });

  it("reports duplicate and malformed ids", () => {
    const proposal = proposalWithQuestions([
      question({ id: "ARCH-Q-001" }),
      question({ id: "ARCH-Q-001" }),
      question({ id: "QUESTION-1" }),
    ]);
    const diagnostics = validateProposal(proposal);

    expect(diagnostics).toContain("open-question id ARCH-Q-001 appears more than once");
    expect(diagnostics).toContain("open-question id QUESTION-1 does not match ARCH-Q-001 style");
  });
});

describe("blocking question invariants", () => {
  it("treats an unresolved blocking question as non-passable", () => {
    const proposal = proposalWithQuestions([question()]);

    expect(unresolvedBlockingQuestionIds(proposal)).toEqual(["ARCH-Q-001"]);
    expect(isProposalPassable(proposal)).toBe(false);
    expect(validateProposal(proposal)).toEqual([]);
  });

  it("treats a resolved question as passable and requires resolution text", () => {
    const resolved = question({
      blocksAcceptance: false,
      resolution: "The user confirmed durable tasks must survive a host restart.",
    });
    const proposal = proposalWithQuestions([resolved]);

    expect(unresolvedBlockingQuestionIds(proposal)).toEqual([]);
    expect(isProposalPassable(proposal)).toBe(true);
    expect(validateProposal(proposal, { previouslyBlockingIds: ["ARCH-Q-001"] })).toEqual([]);
  });

  it("rejects silently flipping a blocking question to non-blocking", () => {
    const proposal = proposalWithQuestions([question({ blocksAcceptance: false })]);
    const diagnostics = validateProposal(proposal, {
      previouslyBlockingIds: ["ARCH-Q-001"],
    });

    expect(diagnostics).toContain(
      "question ARCH-Q-001 became non-blocking without a resolution explaining why",
    );
  });

  it("rejects silently removing a previously blocking question", () => {
    const proposal = proposalWithQuestions([]);
    const diagnostics = validateProposal(proposal, {
      previouslyBlockingIds: ["ARCH-Q-001"],
    });

    expect(diagnostics).toContain(
      "previously blocking question ARCH-Q-001 disappeared without a recorded resolution",
    );
  });

  it("rejects a blocking question that also carries a resolution", () => {
    const proposal = proposalWithQuestions([question({ resolution: "Maybe later." })]);

    expect(validateProposal(proposal)).toContain(
      "blocking question ARCH-Q-001 carries a resolution; a blocking item must be resolved or remain blocking",
    );
  });

  it("rejects reintroducing a previously resolved question as blocking", () => {
    const proposal = proposalWithQuestions([question({ blocksAcceptance: true })]);
    const diagnostics = validateProposal(proposal, {
      resolvedBlockingIds: ["ARCH-Q-001"],
    });

    expect(diagnostics).toContain(
      "resolved question ARCH-Q-001 was reintroduced as blocking to obtain another review reset",
    );
  });

  it("rejects references to unknown decision ids", () => {
    const proposal = proposalWithQuestions([question({ relatedDecisionIds: ["ARCH-999"] })]);

    expect(validateProposal(proposal)).toContain(
      "open question ARCH-Q-001 references unknown decision id ARCH-999",
    );
  });
});

describe("revision routing invariants", () => {
  const entryPoints = ["initial", "reviewer-revision", "post-follow-up", "human-revision"] as const;

  for (const entryPoint of entryPoints) {
    it(`accepts a valid no-input result at the ${entryPoint} entry point`, () => {
      const result = {
        proposal: baseProposal(),
        needsUserInput: false,
        blockingQuestionIds: [],
      };

      expect(validateRevisionRouting(result).valid).toBe(true);
    });

    it(`accepts a no-input result with an unresolved blocker at the ${entryPoint} entry point`, () => {
      const result = {
        proposal: proposalWithQuestions([question()]),
        needsUserInput: false,
        blockingQuestionIds: [],
      };
      const validation = validateRevisionRouting(result);

      expect(validation.valid).toBe(true);
      expect(validation.diagnostics).toEqual([]);
      expect(validation.unresolvedBlockingIds).toEqual(["ARCH-Q-001"]);
      expect(validation.invalidBlockingQuestionIds).toEqual([]);
    });
  }

  it("accepts a needs-input result whose ids are unresolved blockers", () => {
    const result = {
      proposal: proposalWithQuestions([question()]),
      needsUserInput: true,
      blockingQuestionIds: ["ARCH-Q-001"],
    };

    expect(validateRevisionRouting(result).valid).toBe(true);
  });

  it("rejects empty, unknown, non-blocking, resolved, and duplicate routing ids", () => {
    const proposal = proposalWithQuestions([
      question(),
      question({ id: "ARCH-Q-002", blocksAcceptance: false, resolution: "Answered." }),
    ]);

    const empty = validateRevisionRouting({
      proposal,
      needsUserInput: true,
      blockingQuestionIds: [],
    });
    expect(empty.valid).toBe(false);
    expect(empty.diagnostics).toContain("needsUserInput is true but blockingQuestionIds is empty");

    const unknown = validateRevisionRouting({
      proposal,
      needsUserInput: true,
      blockingQuestionIds: ["ARCH-Q-999"],
    });
    expect(unknown.invalidBlockingQuestionIds).toEqual(["ARCH-Q-999"]);

    const nonBlocking = validateRevisionRouting({
      proposal,
      needsUserInput: true,
      blockingQuestionIds: ["ARCH-Q-002"],
    });
    expect(nonBlocking.invalidBlockingQuestionIds).toEqual(["ARCH-Q-002"]);

    const resolved = validateRevisionRouting(
      {
        proposal,
        needsUserInput: true,
        blockingQuestionIds: ["ARCH-Q-001"],
      },
      { resolvedBlockingIds: ["ARCH-Q-001"] },
    );
    expect(resolved.invalidBlockingQuestionIds).toEqual(["ARCH-Q-001"]);

    const duplicate = validateRevisionRouting({
      proposal,
      needsUserInput: true,
      blockingQuestionIds: ["ARCH-Q-001", "ARCH-Q-001"],
    });
    expect(duplicate.invalidBlockingQuestionIds).toEqual(["ARCH-Q-001"]);
  });

  it("rejects routing ids when needsUserInput is false", () => {
    const validation = validateRevisionRouting({
      proposal: baseProposal(),
      needsUserInput: false,
      blockingQuestionIds: ["ARCH-Q-001"],
    });

    expect(validation.valid).toBe(false);
    expect(validation.invalidBlockingQuestionIds).toEqual(["ARCH-Q-001"]);
  });
});
