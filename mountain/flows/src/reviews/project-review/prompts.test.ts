import { describe, expect, it } from "vitest";

import { PROJECT_REVIEW_FAMILY_GUIDANCE, projectReviewPrompt } from "./prompts.js";
import {
  PROJECT_REVIEW_FAMILIES,
  type ProjectReviewFamily,
  type ProjectReviewPromptInput,
} from "./schema.js";

function readonlyContracts(
  overrides: {
    readonly architectureAvailability?: "present" | "absent" | "degraded";
    readonly architectureSection?: string;
    readonly verificationSection?: string;
  } = {},
): ProjectReviewPromptInput["contracts"] {
  const architectureAvailability = overrides.architectureAvailability ?? "absent";
  return {
    schemaVersion: 1,
    consumer: "projectReview",
    snapshot: {
      schemaVersion: 1,
      consumer: "projectReview",
      architecture: {
        mode: "optional",
        context: {
          availability: architectureAvailability,
          ...(overrides.architectureSection === undefined
            ? {}
            : { section: overrides.architectureSection }),
        },
      },
      verification: {
        ok: true,
        contract: { schemaVersion: 1, source: "none", commands: {} },
      },
      surface: { ok: true, present: false },
    },
    sections: {
      ...(overrides.architectureSection === undefined
        ? {}
        : { architecture: overrides.architectureSection }),
      verification:
        overrides.verificationSection ??
        "## Project verification contract\n\nSource: none (no declaration)\nNo verification commands are available for this project.",
      surface: "## Project surface contract\n\nSource: none",
    },
  };
}

function preparedInput(
  family: ProjectReviewFamily,
  overrides: Partial<ProjectReviewPromptInput> = {},
): ProjectReviewPromptInput {
  return {
    input: {
      family,
      scope: "Review the requested project surface.",
      maxFindings: 7,
    },
    contracts: readonlyContracts(),
    ...overrides,
  };
}

describe("projectReviewPrompt family guidance", () => {
  it("renders distinct focus guidance for all seven families", () => {
    const expectedFocus: Readonly<Record<ProjectReviewFamily, string>> = {
      security: "trust boundaries",
      architecture: "ownership",
      docs: "documentation cleanliness",
      "bug-hunt": "reproducible behavior defects",
      "red-team": "adversarially",
      "review-of-review": "bounded evidence digest",
      generalization: "no project flow store yet",
    };

    for (const family of PROJECT_REVIEW_FAMILIES) {
      const prompt = projectReviewPrompt({ input: preparedInput(family) });
      expect(prompt).toContain(`"${family}" review family`);
      expect(prompt).toContain(PROJECT_REVIEW_FAMILY_GUIDANCE[family]);
      expect(prompt).toContain(expectedFocus[family]);
    }
    expect(new Set(Object.values(PROJECT_REVIEW_FAMILY_GUIDANCE)).size).toBe(7);
  });

  it("tells review-of-review to inspect the listed run artifacts read-only with explicit bounds", () => {
    const prompt = projectReviewPrompt({ input: preparedInput("review-of-review") });

    expect(prompt).toMatch(/recorded run id/i);
    expect(prompt).toMatch(/inspect that run's persisted output and artifact files read-only/i);
    expect(prompt).toMatch(
      /do not read unrelated runs or raw event trails beyond bounded excerpts/i,
    );
    expect(prompt).toMatch(/artifacts are unavailable or truncated/i);
  });

  it("states the read-only guarantee, bounded finding policy and no auto-fix behavior", () => {
    const prompt = projectReviewPrompt({ input: preparedInput("security") });

    expect(prompt).toMatch(/Never modify, create, delete, move, or commit files/i);
    expect(prompt).toMatch(/Never activate, merge, push, or open pull requests/i);
    expect(prompt).toContain("at most 7 finding(s)");
    expect(prompt).toContain("never exceed the schema limit of 20");
    expect(prompt).toContain("blocking` or `advisory`");
    expect(prompt).toContain("requiredFix");
    expect(prompt).toMatch(/do not implement fixes/i);
    expect(prompt).not.toContain("pnpm lint");
    expect(prompt).not.toContain("pnpm verify");
    expect(prompt).not.toContain("arch:check");
  });

  it("injects prepared optional context, evidence digest and store digest verbatim", () => {
    const prompt = projectReviewPrompt({
      input: preparedInput("review-of-review", {
        input: {
          family: "review-of-review",
          scope: "Evaluate recent reviews.",
          paths: ["src/review.ts"],
          context: "Context token.",
          runIds: ["run-1"],
          maxFindings: 3,
        },
        contracts: readonlyContracts({
          architectureAvailability: "present",
          architectureSection: "## Project architecture context\n\nARCH_TOKEN",
          verificationSection: "## Project verification contract\n\nVERIFY_TOKEN",
        }),
        evidenceDigest: "## Recent review and retro evidence\n\nEVIDENCE_TOKEN",
        projectFlowsDigest: "## Project flow store (.mountain/flows)\n\nSTORE_TOKEN",
      }),
    });

    expect(prompt).toContain("ARCH_TOKEN");
    expect(prompt).toContain("VERIFY_TOKEN");
    expect(prompt).toContain("EVIDENCE_TOKEN");
    expect(prompt).toContain("STORE_TOKEN");
    expect(prompt).toContain("src/review.ts");
    expect(prompt).toContain("Context token.");
    expect(prompt).toContain("at most 3 finding(s)");
  });

  it("notes architecture absence explicitly instead of failing or inventing rulings", () => {
    const prompt = projectReviewPrompt({
      input: preparedInput("architecture", {
        contracts: readonlyContracts({ architectureAvailability: "degraded" }),
      }),
    });

    expect(prompt).toContain("## Project architecture context");
    expect(prompt).toContain("availability: degraded");
    expect(prompt).toContain("without assuming charter rulings");
  });
  it("integrates shared observation guidance with real-evidence and honest-gap discipline", () => {
    const prompt = projectReviewPrompt({ input: preparedInput("bug-hunt") });

    expect(prompt).toContain("## Real-surface validation");
    expect(prompt).toMatch(/Use the real product surface when one is declared/i);
    expect(prompt).toMatch(/State honestly when a surface could not be observed/i);
    expect(prompt).toMatch(/inspect recorded surface evidence/i);
    expect(prompt).toMatch(/flag any declared surface that was not observed/i);
    expect(prompt).toMatch(/inspect real observable evidence/i);
    expect(prompt).toMatch(/use or break the relevant surface/i);
    expect(prompt).toMatch(
      /state honestly any declared surface or behavior you could not observe/i,
    );
  });
});
