import type { Event } from "../../../../contracts/events/events.types.js";
import type { RunStateBranch } from "../../../../contracts/run-state/run-state.types.js";
import { isPlainObject, type PlainObject } from "../../../../json/json.js";
import { readRunEvents } from "../../../run-store/artifacts/artifacts.js";
import { findLatestPendingWait, readEventBranchId } from "../../../run-store/events/events.js";
import { deriveRunState, isWaitAnswered } from "../../../run-store/run-state/run-state.js";

async function readTrailEvents(runDir: string): Promise<readonly Event[]> {
  try {
    return await readRunEvents(runDir);
  } catch (error) {
    const details =
      error instanceof Error && "failure" in error
        ? (error as { readonly failure?: { readonly details?: unknown } }).failure?.details
        : undefined;
    const causeCode =
      isPlainObject(details) && typeof details.causeCode === "string"
        ? details.causeCode
        : undefined;
    if (causeCode === "ENOENT") {
      return [];
    }
    throw error;
  }
}

/**
 * A parallel-track retry/resume target is only supported when the trail
 * describes a single root split of direct branch children. Anything else —
 * including a pre-P1b trail with no branch events — is replayed through the
 * ordinary single-run path.
 */
export async function hasSupportedRootParallelTrackRetryMetadata(
  runDir: string,
  events?: readonly Event[],
): Promise<boolean> {
  try {
    const trail = events ?? (await readTrailEvents(runDir));
    const state = deriveRunState(trail);
    if (!state.splitOccurred || state.branches.length === 0) {
      return false;
    }
    const rootBranchId =
      state.branches.find((branch) => branch.parentBranchId === undefined)?.branchId ??
      state.rootBranchId;
    return state.branches.every((branch) =>
      branch.branchId === rootBranchId
        ? branch.parentBranchId === undefined
        : branch.parentBranchId === rootBranchId,
    );
  } catch (error) {
    const details =
      error instanceof Error && "failure" in error
        ? (error as { readonly failure?: { readonly details?: unknown } }).failure?.details
        : undefined;
    if (isPlainObject(details) && details.causeCode === "ENOENT") {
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
export async function findAnsweredParallelBranches(
  runDir: string,
  events?: readonly Event[],
): Promise<string[]> {
  try {
    const trail = events ?? (await readTrailEvents(runDir));
    const state = deriveRunState(trail);
    if (!state.splitOccurred) {
      return [];
    }
    const answered: string[] = [];
    for (const branch of state.branches) {
      if (branch.status !== "waiting") continue;
      if (await isWaitAnswered(runDir, branch.wait)) {
        answered.push(branch.branchId);
      }
    }
    return answered;
  } catch {
    return [];
  }
}

/**
 * Branch ids of multiple simultaneously waiting branches on a nested parallel
 * split. Single-continuation wait resume can only replay one branch, so
 * resuming these together is unsupported; callers must refuse explicitly
 * rather than completing with one branch's output and leaving the others
 * waiting. Flat root splits route through the scheduler track resume instead.
 */
export async function findNestedMultipleWaitingBranches(
  events: readonly Event[],
): Promise<readonly string[] | undefined> {
  const state = deriveRunState(events);
  if (!state.splitOccurred) {
    return undefined;
  }
  const rootBranchId =
    state.branches.find((branch) => branch.parentBranchId === undefined)?.branchId ??
    state.rootBranchId;
  const waitingBranches = state.branches.filter((branch) => branch.status === "waiting");
  if (waitingBranches.length < 2) {
    return undefined;
  }
  const hasNestedWaiting = waitingBranches.some(
    (branch) => branch.parentBranchId !== undefined && branch.parentBranchId !== rootBranchId,
  );
  if (!hasNestedWaiting) {
    return undefined;
  }
  return waitingBranches.map((branch) => branch.branchId);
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
  events: readonly Event[],
): Promise<PostJoinPendingWait | undefined> {
  const pendingWait = findLatestPendingWait(events);
  if (pendingWait === undefined) {
    return undefined;
  }

  const branches = await readPersistedBranches(events);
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

async function readPersistedBranches(
  events: readonly Event[],
): Promise<readonly BranchWaitRecord[]> {
  const state = deriveRunState(events);
  return state.branches.map(branchWaitRecordFromFold);
}

function branchWaitRecordFromFold(branch: RunStateBranch): BranchWaitRecord {
  const wait = branch.wait;
  return {
    branchId: branch.branchId,
    status: branch.status,
    ...(branch.joinContinuation === true ? { joinContinuation: true } : {}),
    ...(branch.latestStepId === undefined ? {} : { latestStepId: branch.latestStepId }),
    latestStepIndex: branch.latestStepIndex,
    ...(wait === undefined
      ? {}
      : {
          wait: {
            stepId: wait.stepId,
            waitId: wait.waitId,
            artifactPaths: {
              requestFile: wait.artifactPaths.requestFile,
              answerFile: wait.artifactPaths.answerFile,
            },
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
