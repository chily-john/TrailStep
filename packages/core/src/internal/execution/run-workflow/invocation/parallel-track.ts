import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Event } from "../../../../contracts/events/events.types.js";
import { isPlainObject, type PlainObject } from "../../../../json/json.js";
import { findLatestPendingWait, readEventBranchId } from "../../../run-store/events/events.js";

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

export interface PostJoinPendingWait {
  readonly branchId: string;
  readonly wait: Event;
  /** Step artifact index of the pending wait, when the event records one. */
  readonly stepIndex?: number;
}

interface BranchWaitRecord {
  readonly branchId: string;
  readonly status?: string;
  readonly joinContinuation?: boolean;
  readonly latestStepId?: string;
  readonly latestStepIndex?: number;
  readonly wait?: {
    readonly stepId?: string;
    readonly waitId?: string;
    readonly artifactPaths?: {
      readonly requestFile?: string;
      readonly answerFile?: string;
    };
  };
}

/**
 * The pending wait that belongs to a branch created by a parallel post join,
 * or undefined when the latest wait is an ordinary root/track wait.
 *
 * A post-join wait cannot use the wait-answered track resume: the scheduler
 * retry plan rejects post joins, and the branch is not declared in the
 * workflow's start tree. Such a wait replays through the ordinary
 * single-continuation path instead.
 *
 * The wait event's own `payload.branchId` is authoritative when present. A
 * recorded/legacy wait may carry no branch identity (it was emitted by a
 * resumed post-join branch before this fix, or by an older runtime), and the
 * branch record's wait may be stale (it still points at the branch's previous
 * wait step). Both are matched against the persisted post-join branches by
 * exact artifact path first, then step index, then step id, so a stale branch
 * wait cannot hide the live pending wait. Ambiguous matches stay unresolved
 * rather than guessing a branch.
 */
export async function findPostJoinPendingWait(
  runDir: string,
  events: readonly Event[],
): Promise<PostJoinPendingWait | undefined> {
  const pendingWait = findLatestPendingWait(events);
  if (pendingWait === undefined) {
    return undefined;
  }

  const branches = await readPersistedBranches(runDir);
  const explicitBranchId = readEventBranchId(pendingWait);
  if (explicitBranchId !== undefined) {
    // An explicit branch identity is authoritative: a wait on an ordinary
    // parallel branch must not fall through to a different post-join branch.
    const branch = branches.find((candidate) => candidate.branchId === explicitBranchId);
    if (branch?.joinContinuation !== true) {
      return undefined;
    }
    const explicitStepIndex = readWaitStepIndex(pendingWait);
    return {
      branchId: branch.branchId,
      wait: pendingWait,
      ...(explicitStepIndex === undefined ? {} : { stepIndex: explicitStepIndex }),
    };
  }

  const waitPaths = readWaitArtifactPaths(pendingWait);
  const waitStepIndex = readWaitStepIndex(pendingWait);
  const candidates = branches
    .filter(
      (branch) =>
        branch.joinContinuation === true &&
        branch.status !== "done" &&
        branch.status !== "failed" &&
        branch.status !== "cancelled",
    )
    .map((branch) => ({
      branch,
      rank: matchBranchWait(branch, pendingWait, waitPaths, waitStepIndex),
    }))
    .filter(
      (candidate): candidate is { branch: BranchWaitRecord; rank: number } =>
        candidate.rank !== undefined,
    );
  if (candidates.length === 0) {
    return undefined;
  }
  const bestRank = Math.min(...candidates.map((candidate) => candidate.rank));
  const best = candidates.filter((candidate) => candidate.rank === bestRank);
  if (best.length !== 1) {
    return undefined;
  }
  const branch = best[0]?.branch;
  if (branch === undefined) {
    return undefined;
  }
  return {
    branchId: branch.branchId,
    wait: pendingWait,
    ...(waitStepIndex === undefined ? {} : { stepIndex: waitStepIndex }),
  };
}

async function readPersistedBranches(runDir: string): Promise<readonly BranchWaitRecord[]> {
  const branchIds = await readPersistedBranchIds(runDir);
  const branches: BranchWaitRecord[] = [];
  for (const branchId of branchIds) {
    try {
      const branch = JSON.parse(
        await readFile(join(runDir, "branches", `${branchId}.json`), "utf8"),
      ) as Record<string, unknown>;
      branches.push(toBranchWaitRecord(branchId, branch));
    } catch {
      // A missing/unreadable branch file cannot identify a post-join wait.
    }
  }
  return branches;
}

async function readPersistedBranchIds(runDir: string): Promise<readonly string[]> {
  try {
    const track = JSON.parse(await readFile(join(runDir, "track.json"), "utf8")) as {
      readonly branches?: unknown;
    };
    if (Array.isArray(track.branches) && track.branches.length > 0) {
      return track.branches.filter((branchId): branchId is string => typeof branchId === "string");
    }
  } catch {
    // Fall through to the branch directory for a track-less recorded run.
  }

  try {
    return (await readdir(join(runDir, "branches")))
      .filter((name) => name.endsWith(".json") && !name.endsWith(".state.json"))
      .map((name) => name.slice(0, -".json".length));
  } catch {
    return [];
  }
}

function toBranchWaitRecord(branchId: string, branch: Record<string, unknown>): BranchWaitRecord {
  const wait = isPlainObject(branch.wait) ? branch.wait : undefined;
  const artifactPaths =
    wait !== undefined && isPlainObject(wait.artifactPaths) ? wait.artifactPaths : undefined;
  return {
    branchId,
    ...(typeof branch.status === "string" ? { status: branch.status } : {}),
    ...(branch.joinContinuation === true ? { joinContinuation: true } : {}),
    ...(typeof branch.latestStepId === "string" ? { latestStepId: branch.latestStepId } : {}),
    ...(typeof branch.latestStepIndex === "number"
      ? { latestStepIndex: branch.latestStepIndex }
      : {}),
    ...(wait === undefined
      ? {}
      : {
          wait: {
            ...(typeof wait.stepId === "string" ? { stepId: wait.stepId } : {}),
            ...(typeof wait.waitId === "string" ? { waitId: wait.waitId } : {}),
            ...(artifactPaths === undefined
              ? {}
              : {
                  artifactPaths: {
                    ...(typeof artifactPaths.requestFile === "string"
                      ? { requestFile: artifactPaths.requestFile }
                      : {}),
                    ...(typeof artifactPaths.answerFile === "string"
                      ? { answerFile: artifactPaths.answerFile }
                      : {}),
                  },
                }),
          },
        }),
  };
}

/**
 * Match strength of a post-join branch against a branchless wait: 1 exact
 * artifact path, 2 step index, 3 latest step id, 4 the branch's stale wait id.
 */
function matchBranchWait(
  branch: BranchWaitRecord,
  wait: Event,
  waitPaths: { readonly requestFile: string; readonly answerFile: string } | undefined,
  waitStepIndex: number | undefined,
): number | undefined {
  const branchPaths = branch.wait?.artifactPaths;
  if (
    waitPaths !== undefined &&
    branchPaths !== undefined &&
    (branchPaths.requestFile === waitPaths.requestFile ||
      branchPaths.answerFile === waitPaths.answerFile)
  ) {
    return 1;
  }
  if (waitStepIndex !== undefined && branch.latestStepIndex === waitStepIndex) {
    return 2;
  }
  if (wait.stepId !== undefined && branch.latestStepId === wait.stepId) {
    return 3;
  }
  if (wait.stepId !== undefined && branch.wait?.stepId === wait.stepId) {
    return 4;
  }
  return undefined;
}

function readWaitArtifactPaths(
  wait: Event,
): { readonly requestFile: string; readonly answerFile: string } | undefined {
  const artifactPaths = wait.payload.artifactPaths;
  if (!isPlainObject(artifactPaths)) {
    return undefined;
  }
  const requestFile = artifactPaths.requestFile;
  const answerFile = artifactPaths.answerFile;
  return typeof requestFile === "string" && typeof answerFile === "string"
    ? { requestFile, answerFile }
    : undefined;
}

function readWaitStepIndex(wait: Event): number | undefined {
  const payloadStepIndex = wait.payload.stepIndex;
  if (
    typeof payloadStepIndex === "number" &&
    Number.isInteger(payloadStepIndex) &&
    payloadStepIndex > 0
  ) {
    return payloadStepIndex;
  }
  const artifactPaths = readWaitArtifactPaths(wait);
  const artifactStepId = (artifactPaths?.requestFile ?? artifactPaths?.answerFile)?.match(
    /^steps\/([^/]+)\//u,
  )?.[1];
  const prefix = artifactStepId?.match(/^(\d+)-/u)?.[1];
  if (prefix === undefined) {
    return undefined;
  }
  const stepIndex = Number(prefix);
  return Number.isInteger(stepIndex) && stepIndex > 0 ? stepIndex : undefined;
}
