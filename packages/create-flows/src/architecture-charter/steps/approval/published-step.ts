import { readFile } from "node:fs/promises";

import { type ContinuationResult, done, fail, projectDirectory, step } from "@trailstep/authoring";

import type { ArchitectureCharterOutput } from "../../shared/schemas.js";
import { ArchitecturePublicationConflictError, publishArchitectureArtifacts } from "./publish.js";

export interface PublishAcceptedArtifactsInput extends Record<string, unknown> {
  /** The accepted artifact set rendered in the previous step, by run-dir path. */
  readonly accepted: ArchitectureCharterOutput;
  readonly checkpointId: string;
  readonly projectName?: string;
}

/**
 * Copies the accepted artifact set into `<project>/architecture/`.
 *
 * This is the only step that writes outside the run directory. It reads the
 * documents the previous step rendered rather than re-rendering them, so the
 * published copy is byte-identical to the accepted artifacts, and it refuses
 * (before writing anything) when the target directory holds content this
 * workflow did not generate.
 */
export const publishAcceptedArtifactsStep = step({ id: "publish-accepted-artifacts" }).do(
  async (input: PublishAcceptedArtifactsInput): Promise<ContinuationResult> => {
    const accepted = input.accepted;
    const [charter, openQuestions] = await Promise.all([
      readFile(accepted.charterPath, "utf8"),
      readFile(accepted.openQuestionsPath, "utf8"),
    ]);
    const decisions = await Promise.all(
      accepted.decisions.map(async (decision) => ({
        id: decision.id,
        content: await readFile(decision.path, "utf8"),
      })),
    );
    const [coverage, unchecked, advisories] = await Promise.all([
      readOptional(accepted.limits?.coveragePath),
      readOptional(accepted.limits?.uncheckedPath),
      readOptional(accepted.limits?.advisoriesPath),
    ]);

    const projectRoot = projectDirectory();

    let published: Awaited<ReturnType<typeof publishArchitectureArtifacts>>;
    try {
      published = await publishArchitectureArtifacts({
        projectDirectory: projectRoot,
        artifacts: {
          charter,
          openQuestions,
          decisions,
          checkpointId: input.checkpointId,
          ...(input.projectName === undefined ? {} : { projectName: input.projectName }),
          ...(coverage === undefined && unchecked === undefined && advisories === undefined
            ? {}
            : {
                limits: {
                  ...(coverage === undefined ? {} : { coverage }),
                  ...(unchecked === undefined ? {} : { unchecked }),
                  ...(advisories === undefined ? {} : { advisories }),
                },
              }),
        },
      });
    } catch (error) {
      if (error instanceof ArchitecturePublicationConflictError) {
        return fail({
          code: "architecture_charter_publish_conflict",
          message: error.message,
          details: {
            projectDirectory: projectRoot,
            paths: error.paths,
            charterPath: accepted.charterPath,
          },
        });
      }
      throw error;
    }

    return done({
      ...accepted,
      architecture: {
        directory: published.directory,
        indexPath: published.indexPath,
        charterPath: published.charterPath,
        openQuestionsPath: published.openQuestionsPath,
        decisions: published.decisions,
        created: published.created,
        overwritten: published.overwritten,
      },
    });
  },
);

async function readOptional(path: string | undefined): Promise<string | undefined> {
  return path === undefined ? undefined : await readFile(path, "utf8");
}
