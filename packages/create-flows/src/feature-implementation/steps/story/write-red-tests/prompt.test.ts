import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { writeRedTestsPrompt } from "./prompt.js";

async function acceptedArchitectureContext(): Promise<ResolvedArchitectureContext> {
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

describe("writeRedTestsPrompt", () => {
  it("shows the test slice without leaking green implementation or review guidance", async () => {
    const prompt = writeRedTestsPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(prompt).toContain("Story 001: Active widget story");
    expect(prompt).toContain(
      "### Determinism and durability expectations (architecture/charter.md)",
    );
    expect(prompt).toContain("assert the expectation named in the architecture ruling above");
    expect(prompt).toContain(
      "Every test must contain the assertion that would fail if the behavior regressed",
    );
    expect(prompt).toContain("no `expect(true).toBe(true)` or equivalents");
    expect(prompt).toContain(
      "the command, the assertion that failed, and the observed failure text",
    );
    expect(prompt).toContain("A command that ran zero tests");
    expect(prompt).toContain("Red Phase");
    expect(prompt).toContain("widget-exporter.test.ts");
    expect(prompt).toContain("must fail for the intended");
    expect(prompt).not.toContain("96000ms");
    expect(prompt).not.toContain("NOTE: If you experience a timeout");
    expect(prompt).not.toContain("Story 002");
    expect(prompt).not.toContain("Green Phase");
    expect(prompt).not.toContain("Implement the exporter");
    expect(prompt).not.toContain("Reviewer responsibilities");
    expect(prompt).not.toContain("Review scoring");
    expect(prompt).not.toContain("SubPrompt");
    expect(prompt).not.toContain("SubPrompts");
    expect(prompt).not.toContain("sub-prompt");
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

    expect(prompt).toContain("RED_TEST_CONTEXT_TOKEN");
    expect(prompt).not.toContain("GREEN_CONTEXT_TOKEN");
  });
});
