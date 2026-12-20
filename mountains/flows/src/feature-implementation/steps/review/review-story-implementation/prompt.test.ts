import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { reviewStoryImplementationPrompt } from "./prompt.js";

async function acceptedArchitectureContext(): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs: architectureRefsForStep("review-story-implementation"),
    files: { "charter.md": charter },
    stepId: "review-story-implementation",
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
  const end = next?.index ?? prompt.length;
  return prompt.slice(start, end).trim();
}

describe("reviewStoryImplementationPrompt", () => {
  it("renders the review sections, architecture ruling, story view, and metadata", async () => {
    const prompt = reviewStoryImplementationPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
        explorationSummary: "Relevant files identified.",
        redTestSummary: "Red test created.",
        redEvidence: "pnpm widget:test failed for the intended assertion.",
        implementationSummary: "Implemented exporter.",
        validationSummary: "Focused validation passed.",
        validationCommands: [{ command: "pnpm widget:test", result: "Passed." }],
        gitContext: {
          storyStartCommit: "abc123",
          changedFiles: ["src/widget.ts", "src/widget.test.ts"],
          committedChangedFiles: ["src/widget.ts"],
          uncommittedChangedFiles: ["src/widget.test.ts"],
          committedDiffStat: "src/widget.ts | 2 ++",
          uncommittedDiffStat: "src/widget.test.ts | 4 ++++",
          statusShort: " M src/widget.test.ts",
          warnings: ["baseline recorded"],
        },
      },
    });

    for (const heading of [
      "Role",
      "Review rubric",
      "Test, ownership and caller-path review (blocking)",
      "Story review view",
      "Exploration summary",
      "Red-test summary",
      "Red-test evidence",
      "Implementer summary",
      "Validation summary",
      "Validation commands/results",
      "Story review git metadata",
      "Read-only local inspection commands",
      "Task",
    ]) {
      expect(section(prompt, heading), `section ${heading}`).toBeDefined();
    }

    expect(section(prompt, "Implementation context")).toBeUndefined();
    expect(prompt).toContain("### Critical product guarantees (architecture/charter.md)");
    expect(prompt).toContain("Story 001: Active widget story");
    expect(prompt).toContain("Recorded story start commit: abc123");
    expect(section(prompt, "Story review git metadata")).toContain("- src/widget.ts");
    expect(section(prompt, "Story review git metadata")).toContain("- src/widget.test.ts");
    expect(section(prompt, "Story review git metadata")).toContain("src/widget.ts | 2 ++");
    expect(section(prompt, "Story review git metadata")).toContain("src/widget.test.ts | 4 ++++");
    expect(section(prompt, "Story review git metadata")).toContain("M src/widget.test.ts");
    expect(section(prompt, "Story review git metadata")).toContain("- baseline recorded");
    expect(section(prompt, "Validation commands/results")).toContain("`pnpm widget:test`: Passed.");
    expect(section(prompt, "Read-only local inspection commands")).toContain(
      "git diff abc123..HEAD",
    );
  });

  it("keeps the review read-only and bounded to the active story slice", async () => {
    const prompt = reviewStoryImplementationPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
        gitContext: {
          changedFiles: [],
          committedChangedFiles: [],
          uncommittedChangedFiles: [],
          warnings: [],
        },
      },
    });

    const rubric = section(prompt, "Test, ownership and caller-path review (blocking)") ?? "";
    const role = section(prompt, "Role") ?? "";
    const task = section(prompt, "Task") ?? "";
    expect(role).toContain("read-only review");
    expect(task).toContain("do not run tests");
    expect(task).toContain("do not edit code");
    expect(task).toContain("do not commit");
    expect(rubric).toContain("testAudit");
    expect(rubric).toContain("redToGreen");
    expect(rubric).toContain("callerUsability");
    expect(rubric).toContain("vacuousTests");
    expect(rubric).toContain("duplicateImplementations");
    expect(prompt).not.toContain("diff --git");
    expect(prompt).not.toContain("@@");
    expect(prompt).not.toContain("Feature workflow methodology");
  });

  it("includes reviewer scoped implementation context without leaking other phases", async () => {
    const prompt = reviewStoryImplementationPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        implementationContext: "REVIEW_CONTEXT_TOKEN",
        architectureContext: await acceptedArchitectureContext(),
        gitContext: {
          changedFiles: [],
          committedChangedFiles: [],
          uncommittedChangedFiles: [],
          warnings: [],
        },
      },
    });

    expect(section(prompt, "Implementation context")).toContain("REVIEW_CONTEXT_TOKEN");
    expect(prompt).not.toContain("IMPLEMENTER_CONTEXT_TOKEN");
  });

  it("uses the missing-baseline command form when no story start commit is recorded", async () => {
    const prompt = reviewStoryImplementationPrompt({
      input: {
        currentStory: activeStory,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
        gitContext: {
          changedFiles: [],
          committedChangedFiles: [],
          uncommittedChangedFiles: [],
          warnings: [],
        },
      },
    });

    expect(section(prompt, "Story review git metadata")).toContain(
      "Recorded story start commit: MISSING",
    );
    expect(section(prompt, "Read-only local inspection commands")).toContain(
      "git diff <missing-story-start-commit>..HEAD",
    );
  });
});
