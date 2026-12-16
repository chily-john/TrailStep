import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { writeRedTestsOutput, writeRedTestsPrompt } from "./prompt.js";

async function acceptedArchitectureContext(
  declaresMechanicalRules = true,
): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs: architectureRefsForStep("write-red-tests"),
    files: { "charter.md": charter },
    stepId: "write-red-tests",
    declaresMechanicalRules,
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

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

describe("writeRedTestsPrompt", () => {
  it("renders the test slice, architecture ruling, exploration summary, and task", async () => {
    const prompt = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
        explorationBrief: {
          blocked: false,
          summary: "EXPLORATION_SUMMARY_TOKEN",
          relevantFiles: ["src/widget.ts"],
          testSeams: ["widget-exporter test seam"],
          recommendedValidationCommands: ["pnpm widget:test"],
        },
      },
    });

    expect(section(prompt, "Role")).toBeDefined();
    expect(section(prompt, "Active story test view")).toContain("Story 001: Active widget story");
    expect(section(prompt, "Exploration summary")).toContain("EXPLORATION_SUMMARY_TOKEN");
    expect(section(prompt, "Exploration test seams")).toContain("widget-exporter test seam");
    expect(section(prompt, "Project architecture")).toContain(
      "### Determinism and durability expectations (architecture/charter.md)",
    );
    expect(section(prompt, "Task")).toBeDefined();
  });

  it("injects mechanical rules only when the target architecture declares them", async () => {
    const declared = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(true),
      },
    });
    const undeclared = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(false),
      },
    });

    expect(section(declared, "Architecture gate (mechanical rules)")).toBeDefined();
    expect(section(undeclared, "Architecture gate (mechanical rules)")).toBeUndefined();
  });

  it("keeps the red-test view free of green implementation and review guidance", async () => {
    const prompt = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(prompt).not.toContain("Story 002");
    expect(prompt).not.toContain("Implement the exporter");
    expect(prompt).not.toContain("Review scoring");
    expect(prompt).not.toContain("SubPrompt");
  });

  it("includes red-test scoped implementation context without leaking green scoped context", async () => {
    const prompt = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        implementationContext: "RED_TEST_CONTEXT_TOKEN",
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(section(prompt, "Implementation context")).toContain("RED_TEST_CONTEXT_TOKEN");
    expect(prompt).not.toContain("GREEN_CONTEXT_TOKEN");
  });

  it("pins the red-test output contract fields (wording pin: schema field names are the contract)", async () => {
    const schema = writeRedTestsOutput.jsonSchema;
    expect(schema.required).toEqual(["blocked", "summary", "redEvidence", "changedFiles"]);
    expect(schema.additionalProperties).toBe(false);

    const prompt = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(false),
      },
    });
    expect(prompt).toContain("redEvidence");
    expect(prompt).toContain("blocked");
    expect(prompt).toContain("expect(true).toBe(true)");
  });
});
