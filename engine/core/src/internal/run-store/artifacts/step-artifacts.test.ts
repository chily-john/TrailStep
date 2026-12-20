import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveStepArtifactPaths, writePromptRecord, writeStepOutput } from "./step-artifacts.js";

describe("resolveStepArtifactPaths", () => {
  it("builds zero-padded run-relative step artifact directories with sanitized step ids", async () => {
    const paths = resolveStepArtifactPaths({
      runDir: join(".trailstep", "runs", "ordered-artifacts-run"),
      stepId: "Review & Approve/Plan?",
      stepIndex: 2,
    });

    expect(paths.artifactStepId).toBe("0002-review-approve-plan");
    expect(paths.runRelativeStepDir).toBe("steps/0002-review-approve-plan");
    expect(paths.runRelativeSessionDescriptionFile).toBe(
      "steps/0002-review-approve-plan/session-description.md",
    );
    expect(paths.stepDir).toBe(
      join(".trailstep", "runs", "ordered-artifacts-run", "steps", "0002-review-approve-plan"),
    );
    expect(paths.outputFile).toBe(join(paths.stepDir, "output.json"));
    expect(paths.usageFile).toBe(join(paths.stepDir, "usage.json"));
    expect(paths.interactiveFile).toBe(join(paths.stepDir, "interactive.json"));
    expect(paths.sessionDescriptionFile).toBe(join(paths.stepDir, "session-description.md"));
  });
});

describe("step artifact writer seams", () => {
  it("writePromptRecord creates the parent folder and writes exact prompt bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-prompt-record-"));
    const promptFile = join(dir, "steps", "0001-review", "prompt.md");

    await writePromptRecord({ promptFile, content: "# work prompt\n" });

    await expect(readFile(promptFile, "utf8")).resolves.toBe("# work prompt\n");
  });

  it("writeStepOutput creates the parent folder and writes exact output bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-step-output-"));
    const outputFile = join(dir, "steps", "0001-review", "output.json");

    await writeStepOutput({ outputFile, content: '{"ok":true}\n' });

    await expect(readFile(outputFile, "utf8")).resolves.toBe('{"ok":true}\n');
  });
});
