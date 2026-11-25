import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Event } from "../../../../contracts/events/events.types.js";
import { isPlainObject, type PlainObject } from "../../../../json/json.js";

/**
 * A parallel-track retry/resume target is only supported when `track.json`
 * describes a single root split of direct branch children. Anything else is
 * replayed through the ordinary single-run path.
 */
export async function hasSupportedRootParallelTrackRetryMetadata(runDir: string): Promise<boolean> {
  try {
    const track = JSON.parse(await readFile(join(runDir, "track.json"), "utf8")) as {
      readonly rootBranchId?: unknown;
      readonly splitOccurred?: unknown;
      readonly branches?: unknown;
    };
    if (
      track.splitOccurred !== true ||
      typeof track.rootBranchId !== "string" ||
      !Array.isArray(track.branches) ||
      !track.branches.every((branchId): branchId is string => typeof branchId === "string")
    ) {
      return false;
    }

    const branches = await Promise.all(
      track.branches.map(async (branchId) => {
        const branch = JSON.parse(
          await readFile(join(runDir, "branches", `${branchId}.json`), "utf8"),
        ) as { readonly branchId?: unknown; readonly parentBranchId?: unknown };
        return branch;
      }),
    );

    return branches.every((branch) =>
      branch.branchId === track.rootBranchId
        ? branch.parentBranchId === undefined
        : branch.parentBranchId === track.rootBranchId,
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Branches of a split parallel track whose wait has a recorded answer
 * artifact. Continue resumes these branches; an answer-less human wait parks
 * the track again instead of failing.
 */
export async function findAnsweredParallelBranches(runDir: string): Promise<string[]> {
  try {
    const track = JSON.parse(await readFile(join(runDir, "track.json"), "utf8")) as {
      readonly splitOccurred?: unknown;
      readonly branches?: unknown;
    };
    if (track.splitOccurred !== true || !Array.isArray(track.branches)) {
      return [];
    }
    const answered: string[] = [];
    for (const branchId of track.branches as unknown[]) {
      if (typeof branchId !== "string") continue;
      let branchState: { readonly status?: unknown; readonly wait?: unknown } | undefined;
      try {
        branchState = JSON.parse(
          await readFile(join(runDir, "branches", `${branchId}.json`), "utf8"),
        ) as {
          readonly status?: unknown;
          readonly wait?: unknown;
        };
      } catch {
        continue;
      }
      if (branchState?.status !== "waiting") continue;
      if (
        branchState.wait === undefined ||
        typeof branchState.wait !== "object" ||
        branchState.wait === null
      ) {
        continue;
      }
      const wait = branchState.wait as {
        readonly artifactPaths?: { readonly answerFile?: unknown };
      };
      const answerFile = wait.artifactPaths?.answerFile;
      if (typeof answerFile !== "string") continue;
      try {
        await readFile(join(runDir, answerFile), "utf8");
        answered.push(branchId);
      } catch {
        // no recorded answer artifact
      }
    }
    return answered;
  } catch {
    return [];
  }
}

/** The persisted `workflow.started` input a continue/retry track resumes from. */
export function readWorkflowStartedInput(events: readonly Event[]): PlainObject | undefined {
  const started = events.find((event) => event.type === "workflow.started");
  const input = started?.payload.input;
  return isPlainObject(input) ? input : undefined;
}
