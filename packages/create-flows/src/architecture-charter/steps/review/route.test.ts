import { describe, expect, it } from "vitest";

import { baseProposal } from "../../../../test/fixtures/architecture-charter/fixtures.js";
import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
import { buildInitialCoverage, mergeCoverage } from "../../shared/coverage.js";
import type {
  ArchitectureProposal,
  ArchitectureReviewFinding,
  DraftOpenQuestion,
} from "../../shared/schemas.js";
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

function finding(
  severity: ArchitectureReviewFinding["severity"],
  category: ArchitectureReviewFinding["category"],
  location: string,
  text: string,
  requiredChange: string,
): ArchitectureReviewFinding {
  return { severity, category, location, finding: text, requiredChange };
}

describe("deterministic review routing", () => {
  it("passes only a clean pass with no findings and no unresolved blocking questions", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Clean.", requiredImprovements: [], verification: [] },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review).toEqual({
      passed: true,
      summary: "Clean.",
      requiredImprovements: [],
      verification: [],
    });
  });

  it("passes an advisory-only review and preserves the advisory findings", () => {
    const advisory = finding(
      "advisory",
      "other",
      "charter.purpose",
      "The purpose sentence could be shorter.",
      "Tighten the sentence.",
    );

    const normalized = normalizeReviewResult(
      {
        passed: true,
        summary: "Only polish remains.",
        requiredImprovements: [advisory],
        verification: [],
      },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review.passed).toBe(true);
    expect(normalized.review.requiredImprovements).toEqual([advisory]);
  });

  it("passes a claimed rejection with advisory-only findings and records the advisory-only note", () => {
    const advisory = finding(
      "advisory",
      "other",
      "charter.purpose",
      "The purpose sentence could be shorter.",
      "Tighten the sentence.",
    );

    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "Cosmetic only.",
        requiredImprovements: [advisory],
        verification: [],
      },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review.passed).toBe(true);
    expect(normalized.review.requiredImprovements).toEqual([advisory]);
    expect(normalized.review.summary).toContain("claimed passed:false");
    expect(normalized.review.summary).toContain("treated advisory-only findings as a pass");
  });

  it("treats a finding without severity as non-blocking", () => {
    const legacyFinding = {
      category: "other",
      location: "charter.purpose",
      finding: "A legacy finding persisted before severity existed.",
      requiredChange: "Tighten the sentence.",
    } as unknown as ArchitectureReviewFinding;

    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "Legacy review.",
        requiredImprovements: [legacyFinding],
        verification: [],
      },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.review.passed).toBe(true);
  });

  it("treats a claimed rejection with zero findings as blocking-free", () => {
    // The review step intercepts empty rejections (one consistency re-prompt,
    // then a synthesized blocking contract finding) before this predicate runs.
    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "No finding was returned.",
        requiredImprovements: [],
        verification: [],
      },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.review.passed).toBe(true);
    expect(normalized.review.summary).toBe("No finding was returned.");
  });

  it("rejects one blocking finding", () => {
    const blocking = finding(
      "blocking",
      "poor-ownership",
      "charter.boundaries[0]",
      "The boundary has no owner.",
      "Name the owner.",
    );

    const normalized = normalizeReviewResult(
      { passed: false, summary: "Needs work.", requiredImprovements: [blocking], verification: [] },
      baseProposal(),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toEqual([blocking]);
  });

  it("rejects a claimed pass that still carries blocking findings and records the inconsistency", () => {
    const blocking = finding(
      "blocking",
      "poor-ownership",
      "charter.boundaries[0]",
      "The boundary has no owner.",
      "Name the owner.",
    );

    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [blocking], verification: [] },
      baseProposal(),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.inconsistency).toBe(true);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.summary).toContain("claimed passed:true");
    expect(normalized.review.summary).toContain("routed as rejected");
    expect(normalized.review.requiredImprovements).toEqual([blocking]);
  });

  it("does not record an inconsistency for a claimed pass with advisory findings only", () => {
    const advisory = finding(
      "advisory",
      "unnecessary-content",
      "charter.guarantees[0]",
      "This guarantee repeats the purpose.",
      "Shorten or remove it.",
    );

    const normalized = normalizeReviewResult(
      {
        passed: true,
        summary: "Fine with polish.",
        requiredImprovements: [advisory],
        verification: [],
      },
      baseProposal(),
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review.summary).toBe("Fine with polish.");
  });

  it("independently rejects an unresolved blocking question even when the review claims a pass", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [], verification: [] },
      proposalWithQuestions([question("ARCH-Q-001")]),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.summary).toContain("unresolved blocking question(s) ARCH-Q-001");
    expect(normalized.review.requiredImprovements).toHaveLength(1);
    expect(normalized.review.requiredImprovements[0]).toMatchObject({
      severity: "blocking",
      category: "contract",
      location: "openQuestions",
    });
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("ARCH-Q-001");
  });

  it("keeps reviewer findings and adds the blocking-question contract finding", () => {
    const reviewerFinding = finding(
      "blocking",
      "unsupported-evidence",
      "observations[0]",
      "The durability claim has no path.",
      "Add the source path.",
    );
    const advisory = finding(
      "advisory",
      "other",
      "charter.purpose",
      "The purpose could be shorter.",
      "Tighten it.",
    );

    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "Two problems.",
        requiredImprovements: [reviewerFinding, advisory],
        verification: [],
      },
      proposalWithQuestions([question("ARCH-Q-001")]),
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toHaveLength(3);
    expect(normalized.review.requiredImprovements[0]).toEqual(reviewerFinding);
    expect(normalized.review.requiredImprovements[1]).toEqual(advisory);
    expect(normalized.review.requiredImprovements[2]).toMatchObject({
      severity: "blocking",
      category: "contract",
    });
  });

  it("allows a resolved non-blocking question to remain in a passing proposal", () => {
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Resolved.", requiredImprovements: [], verification: [] },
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

  it("rejects a not-addressed verification entry without a mirrored blocking finding", () => {
    const normalized = normalizeReviewResult(
      {
        passed: true,
        summary: "The ownership finding is not addressed.",
        requiredImprovements: [],
        verification: [{ location: "charter.boundaries[0]", status: "not-addressed" }],
      },
      baseProposal(),
      { priorBlockingLocations: ["charter.boundaries[0]"] },
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.inconsistency).toBe(false);
    expect(normalized.review.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toHaveLength(1);
    expect(normalized.review.requiredImprovements[0]).toMatchObject({
      severity: "blocking",
      category: "contract",
      location: "charter.boundaries[0]",
    });
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("not-addressed");
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("charter.boundaries[0]");
    expect(normalized.review.requiredImprovements[0]?.requiredChange).toContain(
      "charter.boundaries[0]",
    );
  });

  it("rejects a regressed verification entry without a mirrored blocking finding", () => {
    const normalized = normalizeReviewResult(
      {
        passed: true,
        summary: "The ownership boundary regressed.",
        requiredImprovements: [],
        verification: [{ location: "charter.boundaries[0]", status: "regressed" }],
      },
      baseProposal(),
      { priorBlockingLocations: ["charter.boundaries[0]"] },
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toHaveLength(1);
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("regressed");
    expect(normalized.review.requiredImprovements[0]?.finding).toContain("charter.boundaries[0]");
  });

  it("does not synthesize a finding when the reviewer re-raises the not-addressed finding as blocking", () => {
    const blocking = finding(
      "blocking",
      "poor-ownership",
      "charter.boundaries[0]",
      "The boundary has no owner.",
      "Name the owner.",
    );

    const normalized = normalizeReviewResult(
      {
        passed: false,
        summary: "The ownership finding is still open.",
        requiredImprovements: [blocking],
        verification: [{ location: "charter.boundaries[0]", status: "not-addressed" }],
      },
      baseProposal(),
      { priorBlockingLocations: ["charter.boundaries[0]"] },
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toEqual([blocking]);
  });

  it("passes an addressed verification entry with no blocking findings", () => {
    const normalized = normalizeReviewResult(
      {
        passed: true,
        summary: "The ownership finding is addressed.",
        requiredImprovements: [],
        verification: [{ location: "charter.boundaries[0]", status: "addressed" }],
      },
      baseProposal(),
      { priorBlockingLocations: ["charter.boundaries[0]"] },
    );

    expect(normalized.passed).toBe(true);
    expect(normalized.review.passed).toBe(true);
    expect(normalized.review.requiredImprovements).toEqual([]);
  });

  it("independently rejects an inference resolution recorded without human confirmation", () => {
    const proposal = proposalWithQuestions([
      question("ARCH-Q-001", {
        blocksAcceptance: false,
        answerability: "human",
        resolution: "A second writer is out of scope.",
        resolutionBasis: "inference",
        evidenceRefs: ["src/task-store.ts"],
      }),
    ]);

    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [], verification: [] },
      proposal,
      { confirmedInferences: [] },
    );

    expect(normalized.passed).toBe(false);
    expect(normalized.review.requiredImprovements).toEqual([
      expect.objectContaining({
        severity: "blocking",
        category: "hidden-assumption",
        location: "openQuestions.ARCH-Q-001",
      }),
    ]);
  });

  it("passes a confirmed inference and rejects a silently kept inference after correction", () => {
    const proposal = proposalWithQuestions([
      question("ARCH-Q-001", {
        blocksAcceptance: false,
        answerability: "human",
        resolution: "A second writer is out of scope.",
        resolutionBasis: "inference",
        evidenceRefs: ["src/task-store.ts"],
      }),
    ]);

    const confirmed = normalizeReviewResult(
      { passed: true, summary: "Confirmed.", requiredImprovements: [], verification: [] },
      proposal,
      {
        confirmedInferences: [
          {
            questionId: "ARCH-Q-001",
            status: "confirmed",
            resolution: "A second writer is out of scope.",
          },
        ],
      },
    );
    expect(confirmed.passed).toBe(true);

    const corrected = normalizeReviewResult(
      {
        passed: true,
        summary: "Corrected by the human.",
        requiredImprovements: [],
        verification: [],
      },
      proposal,
      {
        confirmedInferences: [
          {
            questionId: "ARCH-Q-001",
            status: "corrected",
            resolution: "A second writer is in scope.",
          },
        ],
      },
    );
    expect(corrected.passed).toBe(false);
    expect(corrected.review.requiredImprovements[0]?.finding).toContain(
      "differs from the human's correction",
    );
  });

  it("synthesizes a blocking contract finding for a repeated empty rejection", () => {
    const finding = synthesizeEmptyRejectionFinding();

    expect(finding.severity).toBe("blocking");
    expect(finding.category).toBe("contract");
    expect(finding.location).toBe("requiredImprovements");
    expect(finding.finding).toContain("empty rejection is not actionable");
    expect(finding.requiredChange).toContain("Return concrete, actionable findings");
  });

  it("blocks a covered fact cell that no decision owns (charter P3-D)", () => {
    const inventory = {
      ...fixtureInventory(),
      facts: [
        {
          name: "run events",
          artifact: "events.jsonl",
          writers: ["packages/core/src/internal/run-store/artifacts/event-log.ts"],
          readers: ["packages/core/src/internal/run-store/artifacts/event-log.ts"],
        },
      ],
      ruleHomes: [
        {
          rule: "path-resolution" as const,
          home: "packages/core/src/internal/run-store/artifacts/paths.ts",
        },
      ],
    };
    const coverage = mergeCoverage(
      buildInitialCoverage(inventory, { inventoryRef: "scripts/arch-inventory.ts" }),
      [
        {
          source: "fact",
          subject: "run events",
          status: "covered",
          ref: "packages/core/src/internal/run-store/artifacts/event-log.ts",
        },
      ],
    ).cells;
    const normalized = normalizeReviewResult(
      { passed: true, summary: "Looks fine.", requiredImprovements: [], verification: [] },
      baseProposal(),
      { inventory, coverage },
    );
    expect(
      normalized.review.requiredImprovements.some(
        (entry) =>
          entry.severity === "blocking" &&
          entry.category === "poor-ownership" &&
          entry.location === "coverage.facts",
      ),
    ).toBe(true);
  });
});
