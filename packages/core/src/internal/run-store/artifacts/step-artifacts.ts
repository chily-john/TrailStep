import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { isWaitIdSegment } from "./wait-artifacts.js";

export interface WaitArtifactPaths {
  readonly requestFile: string;
  readonly answerFile: string;
}

export interface ResolvedWaitArtifactPaths {
  readonly waitDir: string;
  readonly requestFile: string;
  readonly answerFile: string;
  readonly runRelative: WaitArtifactPaths;
}

export interface StepArtifactPaths {
  readonly artifactStepId: string;
  readonly stepDir: string;
  readonly promptFile: string;
  readonly outputFile: string;
  readonly usageFile: string;
  readonly interactiveFile: string;
  readonly sessionDescriptionFile: string;
  readonly runRelativeStepDir: string;
  readonly runRelativeSessionDescriptionFile: string;
}

export function resolveStepArtifactPaths(options: {
  readonly runDir: string;
  readonly stepId: string;
  readonly stepIndex: number;
}): StepArtifactPaths {
  const artifactStepId = `${String(options.stepIndex).padStart(4, "0")}-${sanitizeStepId(
    options.stepId,
  )}`;
  const runRelativeStepDir = `steps/${artifactStepId}`;
  const runRelativeSessionDescriptionFile = `${runRelativeStepDir}/session-description.md`;
  const stepDir = join(options.runDir, "steps", artifactStepId);

  return {
    artifactStepId,
    stepDir,
    promptFile: join(stepDir, "prompt.txt"),
    outputFile: join(stepDir, "output.json"),
    usageFile: join(stepDir, "usage.json"),
    interactiveFile: join(stepDir, "interactive.json"),
    sessionDescriptionFile: join(stepDir, "session-description.md"),
    runRelativeStepDir,
    runRelativeSessionDescriptionFile,
  };
}

/**
 * The single writer seam for step prompt records (working-agent `prompt.md`,
 * interactive `prompt.txt`, and sub-prompt `prompt.txt`). Every execution path
 * writes prompt files through here so N-5 sees one writer module.
 */
export async function writePromptRecord(options: {
  readonly promptFile: string;
  readonly content: string;
}): Promise<void> {
  await mkdir(dirname(options.promptFile), { recursive: true });
  await writeFile(options.promptFile, options.content, "utf8");
}

/**
 * The single writer seam for step output artifacts (`output.json`), shared by
 * the working-agent captured-output path and the sub-prompt path.
 */
export async function writeStepOutput(options: {
  readonly outputFile: string;
  readonly content: string;
}): Promise<void> {
  await mkdir(dirname(options.outputFile), { recursive: true });
  await writeFile(options.outputFile, options.content, "utf8");
}

export function resolveWaitArtifactPaths(options: {
  readonly runDir: string;
  readonly stepArtifactId: string;
  readonly waitId: string;
}): ResolvedWaitArtifactPaths {
  if (!isWaitIdSegment(options.waitId)) {
    throw new TypeError(`Wait id must be a single path-safe segment: ${options.waitId}`);
  }
  const runRelativeWaitDir = `steps/${options.stepArtifactId}/waits/${options.waitId}`;
  const waitDir = join(options.runDir, "steps", options.stepArtifactId, "waits", options.waitId);

  return {
    waitDir,
    requestFile: join(waitDir, "request.json"),
    answerFile: join(waitDir, "answer.json"),
    runRelative: {
      requestFile: `${runRelativeWaitDir}/request.json`,
      answerFile: `${runRelativeWaitDir}/answer.json`,
    },
  };
}

function sanitizeStepId(stepId: string): string {
  return (
    stepId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "step"
  );
}
