import { describe, expect, it } from "vitest";

import { baseProposal } from "../shared/fixtures.js";
import type { ArchitectureProposal, DraftOpenQuestion } from "../shared/schemas.js";
import { normalizeReviewResult, synthesizeEmptyRejectionFinding } from "./route.js";

function question(id: string, overrides: Partial<DraftOpenQuestion> = {}): DraftOpenQuestion {
  return {
    id,
    kind: "question",
    text: `Question ${id}?`,
    consequence: `Consequence ${id}.`,
    blocksAcceptance: true,
    relatedDecisionIds: [],
    ...overrides,
  };
}

function proposalWithQuestions(questions: readonly DraftOpenQuestion[]): ArchitectureProposal {
  return { ...baseProposal(), openQuestions: questions };
}

describe("deterministic review routing", () => {
  it("passes only a clean pass with no findings and no unresolved blocking questions", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Clean.", requiredImprovements: [] },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review).toEqual({
      passed: true,
      summary: "Clean.",
      requiredImprovements: [],
    });
  });

  it("rejects a claimed pass that still carries findings and records the inconsistency", () => {
    const finding = {
      category: "poor-ownership" as const,
      location: "charter.boundaries[0]",
      finding: "The boundary has no owner.",
      requiredChange: "Name the owner.",
    };

    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [finding] },
      baseProposal(),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.inconsistency).toBe(true);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.summary).toContain("claimed passed:true");
    expect(normalized.review.summary).toContain("routed as rejected");
    expect(normalized.review.requiredImprovements).toEqual([finding]);
  });

  it("independently rejects an unresolved blocking question even when the review claims a pass", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [] },
      proposalWithQuestions([question("ARCH-Q-001")]),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.summary).toContain("unresolved blocking question(s) ARCH-Q-001");
    expect(normalized.review.requiredImprovements).toHaveLength(1);
    expect(normalized.review.requiredImprovements[0]).toMatchObject({
      category: "contract",
      location: "openQuestions",
    });
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("ARCH-Q-001");
  });

  it("keeps reviewer findings and adds the blocking-question contract finding", () => {
    const reviewerFinding = {
      category: "unsupported-evidence" as const,
      location: "observations[0]",
      finding: "The durability claim has no path.",
      requiredChange: "Add the source path.",
    };

    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "Two problems.",
        requiredImprovements: [reviewerFinding],
      },
      proposalWithQuestions([question("ARCH-Q-001")]),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toHaveLength(2);
    expect(normalized.review.requiredImprovements[0]).toEqual(reviewerFinding);
    expect(normalized.review.requiredImprovements[1]).toMatchObject({ category: "contract" });
  });

  it("allows a resolved non-blocking question to remain in a passing proposal", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Resolved.", requiredImprovements: [] },
      proposalWithQuestions([
        question("ARCH-Q-001", {
          blocksAcceptance: false,
          resolution: "The user answered the durability question.",
        }),
      ]),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.review.requiredImprovements).toEqual([]);
  });

  it("synthesizes a concrete contract finding for a repeated empty rejection", () => {
    const finding = synthesizeEmptyRejectionFinding();

    expect(finding.category).toBe("contract");
    expect(finding.location).toBe("requiredImprovements");
    expect(finding.finding).toContain("empty rejection is not actionable");
    expect(finding.requiredChange).toContain("Return concrete, actionable findings");
  });
});
