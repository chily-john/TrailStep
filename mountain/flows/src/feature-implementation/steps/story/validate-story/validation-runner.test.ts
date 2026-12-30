import { describe, expect, it } from "vitest";
import { collectValidationCommands, runFocusedStoryValidation } from "./validation-runner.js";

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
    "- `pnpm --filter @mountain/flows test -- widget-exporter.test.ts`",
  ].join("\n"),
};

describe("validate-story deterministic runner", () => {
  it("collects focused validation commands from the story, context, and exploration", () => {
    const commands = collectValidationCommands(
      {
        currentStory: activeStory,
        attempt: 1,
        explorationBrief: {
          blocked: false,
          summary: "explored",
          relevantFiles: [],
          testSeams: [],
          recommendedValidationCommands: ["pnpm --filter @mountain/flows typecheck"],
        },
      },
      ["#### Validation Commands", "- pnpm --filter @mountain/flows lint"].join("\n"),
    );

    expect(commands).toEqual([
      "pnpm --filter @mountain/flows test -- widget-exporter.test.ts",
      "pnpm --filter @mountain/flows lint",
      "pnpm --filter @mountain/flows typecheck",
    ]);
  });

  it("rejects unsafe or broad commands without invoking a validator agent", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-002.md",
          content: [
            "### Story 002",
            "",
            "#### Validation Commands",
            "- pnpm test",
            "- rm -rf dist",
            "- pnpm --filter @mountain/flows test | tee log.txt",
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.blocked).toBe(true);
    expect(output.validationPassed).toBe(false);
    expect(output.commands).toEqual([
      {
        command: "pnpm test",
        result:
          "skipped: broad package validation is not run per-story; add --filter, a package path, or a specific test file for story validation",
      },
      { command: "rm -rf dist", result: "skipped: command 'rm' is not allowlisted" },
      {
        command: "pnpm --filter @mountain/flows test | tee log.txt",
        result: "skipped: shell metacharacter '|' is not allowlisted",
      },
    ]);
  });

  it("does not count a skipped required command as passing when another command passes", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-008.md",
          content: [
            "### Story 008",
            "",
            "#### Validation Commands",
            "- rm -rf dist",
            "- node -e \"console.log('focused ok')\"",
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(false);
    expect(output.summary).toContain("Focused validation failed");
    expect(output.summary).toContain("1 skipped");
    expect(output.commands.map((item) => item.result)).toEqual([
      "skipped: command 'rm' is not allowlisted",
      "passed: focused ok",
    ]);
  });

  it("executes allowlisted focused commands and returns bounded command evidence", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-003.md",
          content: [
            "### Story 003",
            "",
            "#### Validation Commands",
            "- node -e \"console.log('focused ok')\"",
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.blocked).toBe(false);
    expect(output.validationPassed).toBe(true);
    expect(output.summary).toContain("Focused validation passed");
    expect(output.commands).toEqual([
      { command: "node -e \"console.log('focused ok')\"", result: "passed: focused ok" },
    ]);
  });

  it("fails a command that exceeds the bounded timeout with a meaningful message", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-009.md",
          content: [
            "### Story 009",
            "",
            "#### Validation Commands",
            '- node -e "setTimeout(function(){}, 5000)"',
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
      commandTimeoutMs: 50,
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(false);
    expect(output.summary).toContain("Focused validation failed");
    expect(output.commands).toEqual([
      {
        command: 'node -e "setTimeout(function(){}, 5000)"',
        result: expect.stringContaining("failed: timed out after 50ms"),
      },
    ]);
  });

  it("does not accept a command that exited zero without running a test", async () => {
    const skippedSuite =
      "node -e \"console.log('Test Files 1 skipped (1)');console.log('Tests 2 skipped (2)')\"";
    const noMatchingFile = "node -e \"console.log('No test files found')\"";

    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-004.md",
          content: [
            "### Story 004",
            "",
            "#### Validation Commands",
            `- ${skippedSuite}`,
            `- ${noMatchingFile}`,
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(true);
    expect(output.blockedReason).toContain("Focused validation ran no tests");
    expect(output.summary).toContain("2 ran no tests");
    expect(output.commands.map((item) => item.result)).toEqual([
      "passed: Test Files 1 skipped (1)\nTests 2 skipped (2)",
      "passed: No test files found",
    ]);
  });

  it("detects a vacuous summary beyond the stored-output head", async () => {
    const longTailSkipped =
      "node -e \"console.log('x'.repeat(6000)); console.log('Tests 2 skipped (2)')\"";
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-006.md",
          content: ["### Story 006", "", "#### Validation Commands", `- ${longTailSkipped}`].join(
            "\n",
          ),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(true);
    expect(output.summary).toContain("1 ran no tests");
    expect(output.commands[0]?.result).toContain("Tests 2 skipped (2)");
  });

  it("maps a missing workflow cwd to the legacy skipped string", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-010.md",
          content: [
            "### Story 010",
            "",
            "#### Validation Commands",
            "- node -e \"console.log('focused ok')\"",
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: undefined,
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(true);
    expect(output.commands).toEqual([
      {
        command: "node -e \"console.log('focused ok')\"",
        result: "skipped: workflow cwd is unavailable",
      },
    ]);
  });

  it("keeps mixed vacuous evidence on the failed-validation path instead of passing", async () => {
    const output = await runFocusedStoryValidation({
      validationInput: {
        currentStory: {
          path: "story-005.md",
          content: [
            "### Story 005",
            "",
            "#### Validation Commands",
            "- node -e \"console.log('focused ok')\"",
            "- node -e \"console.log('Tests 2 skipped (2)')\"",
          ].join("\n"),
        },
        attempt: 1,
      },
      cwd: process.cwd(),
    });

    expect(output.validationPassed).toBe(false);
    expect(output.blocked).toBe(false);
    expect(output.summary).toContain("1 ran no tests");
  });
});
