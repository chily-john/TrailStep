import { describe, expect, it } from "vitest";

import { type ReviewResult, reviewOutput, reviewPasses } from "./review-schema.js";

function review(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    score: 5,
    summary: "Meets the methodology.",
    methodologyRatings: {
      tdd: 5,
      verticalSlicing: 5,
      tracerBullet: 5,
      dependencies: 5,
      architecture: 5,
    },
    requiredImprovements: [],
    testAudit: {
      redToGreen:
        "pnpm exec vitest run widget.test.ts: red on `exports widget` before the change, green after.",
      callerUsability: "exportWidgets() is one call from the package entry point.",
      vacuousTests: [],
      duplicateImplementations: [],
    },
    ...overrides,
  };
}

describe("reviewPasses", () => {
  it("passes a scored review that carries red/green evidence, a caller path, and no findings", () => {
    expect(reviewPasses(review())).toBe(true);
  });

  it("fails a review that claims no red/green evidence, whatever the score", () => {
    const passingScoreWithoutEvidence = review({
      testAudit: { ...review().testAudit, redToGreen: "   " },
    });

    expect(passingScoreWithoutEvidence.score).toBe(5);
    expect(reviewPasses(passingScoreWithoutEvidence)).toBe(false);
  });

  it("fails a review that records one vacuous test, whatever the score", () => {
    const reviewWithVacuousTest = review({
      testAudit: {
        ...review().testAudit,
        vacuousTests: [
          {
            file: "src/widget.test.ts",
            test: "exports widgets",
            reason: "Both bodies assert only `expect(true).toBe(true)`.",
          },
        ],
      },
    });

    expect(reviewWithVacuousTest.score).toBe(5);
    expect(reviewPasses(reviewWithVacuousTest)).toBe(false);
  });

  it("fails a review that records a second implementation of an owned rule", () => {
    const reviewWithDuplicate = review({
      testAudit: {
        ...review().testAudit,
        duplicateImplementations: [
          {
            rule: "path resolution",
            existingHome: "src/config/paths.ts",
            newImplementation: "src/widget/resolve-path.ts",
          },
        ],
      },
    });

    expect(reviewPasses(reviewWithDuplicate)).toBe(false);
  });

  it("fails a review that claims no caller path", () => {
    expect(
      reviewPasses(review({ testAudit: { ...review().testAudit, callerUsability: "" } })),
    ).toBe(false);
  });

  it("still fails a low score that carries complete evidence", () => {
    expect(reviewPasses(review({ score: 3 }))).toBe(false);
  });

  it("fails a legacy review persisted before the evidence contract", () => {
    const { testAudit: _testAudit, ...legacy } = review();

    expect(reviewPasses(legacy as unknown as ReviewResult)).toBe(false);
  });

  it("rejects null or partial persisted audits without throwing", () => {
    for (const audit of [null, undefined, "audit", []]) {
      expect(reviewPasses(review({ testAudit: audit as never }))).toBe(false);
    }
    expect(
      reviewPasses(review({ testAudit: { ...review().testAudit, vacuousTests: null } as never })),
    ).toBe(false);
    expect(
      reviewPasses(
        review({ testAudit: { ...review().testAudit, duplicateImplementations: {} } as never }),
      ),
    ).toBe(false);
    const { vacuousTests: _vacuousTests, ...partial } = review().testAudit;
    expect(reviewPasses(review({ testAudit: partial as never }))).toBe(false);
  });

  it("rejects whitespace-only audit strings even when arrays are arrays", () => {
    expect(
      reviewPasses(review({ testAudit: { ...review().testAudit, redToGreen: " \t\n " } })),
    ).toBe(false);
    expect(
      reviewPasses(review({ testAudit: { ...review().testAudit, callerUsability: "   " } })),
    ).toBe(false);
  });
});

describe("reviewOutput schema", () => {
  it("requires the testAudit object", () => {
    const { testAudit: _testAudit, ...withoutTestAudit } = review();

    expect(reviewOutput.jsonSchema.required).toContain("testAudit");
    expect(reviewOutput.diagnostics(withoutTestAudit)).not.toHaveLength(0);
  });

  it("rejects blank audit strings and unknown audit fields", () => {
    const blankEvidence = review({
      testAudit: { ...review().testAudit, redToGreen: "" },
    });
    const unknownField = review({
      testAudit: { ...review().testAudit, extra: "not in the contract" } as never,
    });

    expect(reviewOutput.diagnostics(blankEvidence)).not.toHaveLength(0);
    expect(reviewOutput.diagnostics(unknownField)).not.toHaveLength(0);
  });
});
