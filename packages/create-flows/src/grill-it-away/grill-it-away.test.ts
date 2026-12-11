import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { runWorkflow, TRAILSTEP_GITIGNORE_BODY } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { grillItAway } from "./grill-it-away.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd });
  return stdout.trimEnd();
}

async function handleNonGreenStoryPhase(request: {
  readonly outputFile: string;
}): Promise<{ readonly exitCode: number } | undefined> {
  if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
    await writeFile(
      request.outputFile,
      [
        "# Implementation Strategy",
        "",
        "Build the widget exporter in small, reviewed story slices.",
      ].join("\n"),
      "utf8",
    );
    return { exitCode: 0 };
  }

  if (request.outputFile.includes("explore-story")) {
    await writeFile(
      request.outputFile,
      JSON.stringify({
        blocked: false,
        summary: "Explored the active story.",
        relevantFiles: ["widget.txt"],
        testSeams: ["widget behavior"],
        recommendedValidationCommands: ["pnpm --filter @trailstep/create-flows test"],
      }),
      "utf8",
    );
    return { exitCode: 0 };
  }

  if (request.outputFile.includes("write-red-tests")) {
    await writeFile(
      request.outputFile,
      JSON.stringify({
        blocked: false,
        summary: "Wrote a focused behavioral red test.",
        redEvidence: "Focused test failed for the intended behavior.",
        changedFiles: ["widget.test.ts"],
      }),
      "utf8",
    );
    return { exitCode: 0 };
  }

  if (request.outputFile.includes("validate-story")) {
    await writeFile(
      request.outputFile,
      JSON.stringify({
        blocked: false,
        summary: "Focused validation passed.",
        commands: [{ command: "pnpm --filter @trailstep/create-flows test", result: "passed" }],
        validationPassed: true,
      }),
      "utf8",
    );
    return { exitCode: 0 };
  }

  return undefined;
}

async function createGrillItAwayProject(prefix: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(cwd, "architecture"), { recursive: true });
  await writeFile(
    join(cwd, "architecture", "README.md"),
    "# Architecture\n\nAccepted architecture rulings for this test project.\n",
    "utf8",
  );
  await writeFile(
    join(cwd, "architecture", "charter.md"),
    [
      "# Accepted Architecture Charter",
      "",
      "## Product purpose",
      "",
      "Export widgets from the existing dashboard.",
      "",
      "## Important non-goals",
      "",
      "- No hosted widget service.",
      "",
      "## Critical product guarantees",
      "",
      "- Keep runs durable across process exits.",
      "",
      "## Named replaceable boundaries",
      "",
      "### Provider adapter seam",
      "",
      "- Provider flags stay out of workflow definitions.",
      "",
      "## Determinism and durability expectations",
      "",
      "- Story output stays byte-stable for the same input.",
      "",
      "## Credible near-term axes of variation",
      "",
      "- Provider target: pi, claude, codex or gemini.",
    ].join("\n"),
    "utf8",
  );
  return cwd;
}

describe("grill-it-away", () => {
  it("fails when the completion payload does not match the conversation schema", async () => {
    const cwd = await createGrillItAwayProject("trailstep-grill-it-away-invalid-");

    const result = await runWorkflow({
      workflow: grillItAway,
      input: {},
      runName: "grill-it-away-invalid-run",
      cwd,
      trailstepConfig: {
        version: 1,
        customProviders: {
          terminalAgent: { binary: "terminal-agent", interactiveArgs: ["{{promptFile}}"] },
        },
        agents: {
          medium: [{ provider: "terminalAgent" }],
        },
      },
      processRunner: async (call) => {
        const interactiveFile = call.env?.TRAILSTEP_INTERACTIVE_FILE;
        const protocol = JSON.parse(await readFile(interactiveFile ?? "", "utf8"));
        await writeFile(protocol.outputFile, `${JSON.stringify({}, null, 2)}\n`, "utf8");
        await writeFile(
          interactiveFile ?? "",
          `${JSON.stringify({ ...protocol, status: "completed" }, null, 2)}\n`,
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("failure");
  });

  it("once grilling completes, grill-it-away proceeds into feature-implementation's create-feature-doc with the transcript, and runs the full reviewed pipeline through to done", async () => {
    const cwd = await createGrillItAwayProject("trailstep-grill-it-away-pipeline-");
    await git(cwd, ["init"]);
    await git(cwd, ["config", "user.email", "trailstep@example.test"]);
    await git(cwd, ["config", "user.name", "TrailStep Test"]);
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(join(cwd, ".trailstep", ".gitignore"), TRAILSTEP_GITIGNORE_BODY, "utf8");
    await writeFile(join(cwd, "README.md"), "# test repo\n", "utf8");
    await git(cwd, ["add", "README.md", "architecture", ".trailstep/.gitignore"]);
    await git(cwd, ["commit", "-m", "initial commit"]);
    const transcript = "User: I want a widget.\nAgent: Tell me more...\nUser: ...";

    const passingReview = {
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
    };

    let createFeatureDocPrompt: string | undefined;
    let implementationStrategyPrompt: string | undefined;
    let writeRedTestsPrompt: string | undefined;
    let reviewStoryImplementationPrompt: string | undefined;

    const result = await runWorkflow({
      workflow: grillItAway,
      input: {},
      runName: "grill-it-away-pipeline-run",
      cwd,
      trailstepConfig: {
        version: 1,
        customProviders: {
          terminalAgent: { binary: "terminal-agent", interactiveArgs: ["{{promptFile}}"] },
          worker: { binary: "worker-agent" },
        },
        agents: {
          small: [{ provider: "worker" }],
          medium: [{ provider: "worker" }],
          large: [{ provider: "worker" }],
        },
        workflows: {
          "grill-it-away": {
            agents: {
              grillingAgent: [{ provider: "terminalAgent" }],
            },
          },
        },
      },
      processRunner: async (call) => {
        const interactiveFile = call.env?.TRAILSTEP_INTERACTIVE_FILE;
        const protocol = JSON.parse(await readFile(interactiveFile ?? "", "utf8"));
        await writeFile(
          protocol.outputFile,
          `${JSON.stringify({ conversation: transcript }, null, 2)}\n`,
          "utf8",
        );
        await writeFile(
          interactiveFile ?? "",
          `${JSON.stringify({ ...protocol, status: "completed" }, null, 2)}\n`,
          "utf8",
        );
        return { exitCode: 0 };
      },
      workingAgentProcessRunner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          implementationStrategyPrompt = await readFile(request.promptFile, "utf8");
        }
        if (request.outputFile.includes("write-red-tests")) {
          writeRedTestsPrompt = await readFile(request.promptFile, "utf8");
        }
        if (request.outputFile.includes("review-story-implementation")) {
          reviewStoryImplementationPrompt = await readFile(request.promptFile, "utf8");
        }
        const splitPhaseResult = await handleNonGreenStoryPhase(request);
        if (splitPhaseResult) {
          return splitPhaseResult;
        }

        if (request.outputFile.includes("create-feature-doc")) {
          createFeatureDocPrompt = await readFile(request.promptFile, "utf8");
          await writeFile(
            request.outputFile,
            "# Feature Doc\n\nA widget exporter feature.",
            "utf8",
          );
          return { exitCode: 0 };
        }

        if (request.outputFile.includes("slice-implementation-stories")) {
          await writeFile(
            request.outputFile,
            [
              "# Implementation Doc",
              "",
              "Overview of the widget exporter plan.",
              "",
              "<!-- trailstep-story-boundary -->",
              "",
              "## Story 001: Build the widget exporter core",
              "",
              "Implement the core widget exporter behavior.",
              "",
              "### Validation Commands",
              "",
              "- `git status --short`",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        }

        if (request.outputFile.includes("review-implementation-strategy")) {
          await writeFile(request.outputFile, JSON.stringify(passingReview), "utf8");
          return { exitCode: 0 };
        }

        if (request.outputFile.includes("implement-green")) {
          await writeFile(
            request.outputFile,
            JSON.stringify({
              blocked: false,
              summary: "Implemented the widget exporter core with passing tests.",
              changedFiles: ["widget.txt"],
            }),
            "utf8",
          );
          return { exitCode: 0 };
        }

        if (request.outputFile.includes("review-story-implementation")) {
          await writeFile(request.outputFile, JSON.stringify(passingReview), "utf8");
          return { exitCode: 0 };
        }

        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toMatchObject({
      status: "implemented",
      storyCount: 1,
      completedStories: ["Story 001: Build the widget exporter core"],
    });

    expect(implementationStrategyPrompt).toContain("## Project architecture");
    expect(implementationStrategyPrompt).toContain(
      "### Critical product guarantees (architecture/charter.md)",
    );
    expect(implementationStrategyPrompt).toContain(
      "### Named replaceable boundaries (architecture/charter.md)",
    );

    const grillStartedIndex = result.events.findIndex(
      (event) => event.type === "step.started" && event.stepId === "grill",
    );
    const createFeatureDocStartedIndex = result.events.findIndex(
      (event) => event.type === "step.started" && event.stepId === "create-feature-doc",
    );

    expect(grillStartedIndex).toBeGreaterThanOrEqual(0);
    expect(createFeatureDocStartedIndex).toBeGreaterThan(grillStartedIndex);

    expect(createFeatureDocPrompt).toContain(transcript);
    expect(createFeatureDocPrompt).toContain("### Product purpose (architecture/charter.md)");
    expect(createFeatureDocPrompt).toContain("### Important non-goals (architecture/charter.md)");
    expect(createFeatureDocPrompt).not.toContain("### Critical product guarantees");

    // Story-loop entrants re-read the persisted context instead of inheriting
    // the planner's input, so the red-test prompt proves that path is threaded.
    expect(writeRedTestsPrompt).toContain(
      "### Determinism and durability expectations (architecture/charter.md)",
    );
    expect(writeRedTestsPrompt).not.toContain("### Critical product guarantees");
    expect(reviewStoryImplementationPrompt).toContain(
      "### Critical product guarantees (architecture/charter.md)",
    );
    expect(reviewStoryImplementationPrompt).not.toContain("### Determinism and durability");
  });
});
