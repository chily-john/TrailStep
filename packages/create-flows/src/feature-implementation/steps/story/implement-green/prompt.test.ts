import { describe, expect, it } from "vitest";
import { implementGreenOutput, implementGreenPrompt } from "./prompt.js";

const activeStory = {
  path: "story-001.md",
  content: [
    "### Story 001: Active widget story",
    "",
    "#### Goal",
    "Build the widget exporter core.",
    "",
    "#### Acceptance Criteria",
    "- Exports widgets through the public API.",
    "",
    "#### Red Phase",
    "Create widget-exporter.test.ts with a failing export assertion.",
    "",
    "#### Green Phase",
    "Implement the exporter.",
    "",
    "#### Validation Commands",
    "pnpm widget:test",
  ].join("\n"),
};

function section(prompt: string, heading: string): string | undefined {
  const entries = [...prompt.matchAll(/^## (?!#)(.+)$/gmu)];
  const index = entries.findIndex((match) => match[1]?.trim() === heading);
  if (index === -1) {
    return undefined;
  }
  const match = entries[index];
  const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
  const next = entries[index + 1];
  return prompt.slice(start, next?.index ?? prompt.length).trim();
}

describe("implementGreenPrompt", () => {
  it("renders the active story implementation view and task without leaking red-test-only guidance", () => {
    const prompt = implementGreenPrompt({ input: { currentStory: activeStory, attempt: 1 } });

    expect(section(prompt, "Role")).toBeDefined();
    expect(section(prompt, "Active story implementation view")).toContain(
      "Story 001: Active widget story",
    );
    expect(section(prompt, "Task")).toBeDefined();
    expect(section(prompt, "Active story implementation view")).not.toContain("Red Phase");
    expect(prompt).not.toContain("Story 002");
    expect(prompt).not.toContain("widget-exporter.test.ts");
    expect(prompt).not.toContain("Review scoring");
    expect(prompt).not.toContain("SubPrompt");
  });

  it("renders optional previous-review and validation-failure sections only when supplied", () => {
    const withoutRetry = implementGreenPrompt({
      input: { currentStory: activeStory, attempt: 1 },
    });
    expect(section(withoutRetry, "Previous review summary")).toBeUndefined();
    expect(section(withoutRetry, "Previous validation failure")).toBeUndefined();

    const withReview = implementGreenPrompt({
      input: {
        currentStory: activeStory,
        attempt: 2,
        previousReviewSummary: "REVIEW_SUMMARY_TOKEN",
        requiredImprovements: ["IMPROVEMENT_TOKEN"],
      },
    });
    expect(section(withReview, "Previous review summary")).toContain("REVIEW_SUMMARY_TOKEN");
    expect(section(withReview, "Previous review summary")).toContain("IMPROVEMENT_TOKEN");

    const withValidation = implementGreenPrompt({
      input: {
        currentStory: activeStory,
        attempt: 2,
        failedValidationSummary: "VALIDATION_SUMMARY_TOKEN",
        failedValidationCommands: [{ command: "pnpm widget:test", result: "FAILED_TOKEN" }],
      },
    });
    expect(section(withValidation, "Previous validation failure")).toContain(
      "VALIDATION_SUMMARY_TOKEN",
    );
    expect(section(withValidation, "Previous validation failure")).toContain("pnpm widget:test");
    expect(section(withValidation, "Previous validation failure")).toContain("FAILED_TOKEN");
  });

  it("renders exploration and red-test evidence into their own sections", () => {
    const prompt = implementGreenPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        explorationBrief: {
          blocked: false,
          summary: "EXPLORATION_SUMMARY_TOKEN",
          relevantFiles: [],
          testSeams: [],
          recommendedValidationCommands: [],
        },
        redTestSummary: {
          blocked: false,
          summary: "RED_SUMMARY_TOKEN",
          redEvidence: "RED_EVIDENCE_TOKEN",
          changedFiles: ["widget.test.ts"],
        },
      },
    });

    expect(section(prompt, "Exploration summary")).toContain("EXPLORATION_SUMMARY_TOKEN");
    expect(section(prompt, "Red-test summary")).toContain("RED_SUMMARY_TOKEN");
    expect(section(prompt, "Red evidence")).toContain("RED_EVIDENCE_TOKEN");
  });

  it("includes green scoped implementation context without leaking red-test scoped context", () => {
    const prompt = implementGreenPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        implementationContext: "GREEN_CONTEXT_TOKEN",
      },
    });

    expect(section(prompt, "Implementation context")).toContain("GREEN_CONTEXT_TOKEN");
    expect(prompt).not.toContain("RED_TEST_CONTEXT_TOKEN");
  });

  it("injects mechanical rules only when the target architecture declares them", () => {
    const undeclared = implementGreenPrompt({
      input: { currentStory: activeStory, attempt: 1, architectureContext: { refs: [] } },
    });
    expect(section(undeclared, "Architecture gate (mechanical rules)")).toBeUndefined();

    const declared = implementGreenPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: { refs: [], mechanicalRulesDeclared: true },
      },
    });
    expect(section(declared, "Architecture gate (mechanical rules)")).toBeDefined();
    expect(declared).toContain("pnpm arch:check --changed");
  });

  it("pins the focused-red-evidence instruction and output contract (wording pin: smallest-slice and no-red-test-editing are the step contract)", () => {
    const prompt = implementGreenPrompt({ input: { currentStory: activeStory, attempt: 1 } });
    const task = section(prompt, "Task") ?? "";
    expect(task).toContain("smallest production-code slice");
    expect(task).toContain("Do not edit the red test");
    expect(task).toContain("zero tests");

    const schema = implementGreenOutput.jsonSchema;
    expect(schema.required).toEqual(["blocked", "summary", "changedFiles"]);
    expect(schema.additionalProperties).toBe(false);
  });
});
