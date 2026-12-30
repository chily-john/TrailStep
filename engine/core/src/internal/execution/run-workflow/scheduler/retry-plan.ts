import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { RunStateBranch } from "../../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelFailurePolicy } from "../../../authoring/step/step.js";
import { isParallelNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import {
  deriveRunState,
  isWaitAnswered,
  matchPlannedBranch,
} from "../../../run-store/run-state/run-state.js";
import type { RunContinuationResult } from "../../continuation/continuation.js";
import { plannedBranchBasePath } from "../../resume/replay-completed-steps/replay-completed-steps.js";
import {
  resolveBranchNodeFromHistory,
  resolveParallelSplitNodeFromHistory,
} from "../../resume/resume.js";
import { invalidArrayCandidateFailure, isRunnableBranchCandidate } from "./branch-identity.js";
import type {
  BranchState,
  PendingJoin,
  QueuedBranch,
  RunWorkflowTrackRetryOptions,
} from "./scheduler.types.js";
import { branchSettlementForJoin } from "./track-state.js";

export async function createPersistedTrackRetryPlan(input: {
  readonly nodes: readonly ContinuationResult[];
  readonly rootIsArray?: boolean;
  readonly events?: readonly Event[];
  readonly runDir: string;
  readonly workflowId: string;
  readonly initialSource: string;
  readonly track?: RunWorkflowTrackRetryOptions;
}): Promise<
  | {
      readonly status: "success";
      readonly branches: readonly BranchState[];
      readonly queue: readonly QueuedBranch[];
      readonly pendingJoins: readonly PendingJoin[];
      readonly splitOccurred: boolean;
    }
  | { readonly status: "failure"; readonly failure: RunContinuationResult }
> {
  const events = input.events ?? [];
  const branchScheduling = readBranchSchedulingMetadata(events);
  const state = deriveRunState(events);
  const branches = state.branches.map((branch) =>
    branchStateFromFold(branch, branchScheduling.get(branch.branchId) ?? DEFAULT_BRANCH_SCHEDULING),
  );
  const splitOccurred = state.splitOccurred;
  const rootBranchId =
    state.branches.find((branch) => branch.parentBranchId === undefined)?.branchId ??
    state.rootBranchId;

  const retryRootParallelNode =
    input.nodes.length === 1 && isParallelNode(input.nodes[0]) ? input.nodes[0] : undefined;
  const retryCandidateNodes = retryRootParallelNode?.nodes ?? input.nodes;
  const waitAnsweredContinue = input.track?.mode === "wait-answered";
  // A root parallel `.post` join that has already materialized its join
  // continuation branch (for example an owner wait inside the post branch) is
  // resumable even though a root `.post` join that is still pending is not.
  const rootPostJoinMaterialized = branches.some(
    (branch) => branch.parentBranchId === rootBranchId && branch.joinContinuation === true,
  );
  if (
    retryRootParallelNode?.postContinuation !== undefined &&
    !(waitAnsweredContinue && rootPostJoinMaterialized)
  ) {
    return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
  }

  if (!retryCandidateNodes.every(isRunnableBranchCandidate)) {
    return { status: "failure", failure: invalidArrayCandidateFailure(input.initialSource) };
  }

  if (branches.some((branch) => branch.joinContinuation === true) && !waitAnsweredContinue) {
    return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
  }
  if (!waitAnsweredContinue && branches.some((branch) => branch.pendingPostJoin === true)) {
    return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
  }

  const branchKeyByBranchId = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "branch.created") continue;
    const branchId = event.payload.branchId;
    const branchKey = event.payload.branchKey;
    if (typeof branchId === "string" && typeof branchKey === "string") {
      branchKeyByBranchId.set(branchId, branchKey);
    }
  }
  const plannedStart: ContinuationResult =
    input.rootIsArray === true
      ? (input.nodes as unknown as ContinuationResult)
      : (input.nodes[0] as ContinuationResult);

  const parentBranchIds = new Set(
    branches
      .map((branch) => branch.parentBranchId)
      .filter((parentBranchId): parentBranchId is string => parentBranchId !== undefined),
  );
  const selection = await selectPersistedBranchesForRetry(branches, input.track, input.runDir);
  if (selection.status === "failure") {
    return selection;
  }

  const pendingJoins: PendingJoin[] = [];
  if (waitAnsweredContinue) {
    for (const parent of branches.filter((branch) => branch.pendingPostJoin === true)) {
      // A parent whose `.post` join already materialized a join-continuation
      // branch has no pending join left to reconstruct; the join branch itself
      // is resumed through the queue.
      const joinAlreadyMaterialized = branches.some(
        (branch) => branch.parentBranchId === parent.branchId && branch.joinContinuation === true,
      );
      if (joinAlreadyMaterialized) {
        continue;
      }
      const children = branches.filter((branch) => branch.parentBranchId === parent.branchId);
      if (children.length === 0) {
        return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
      }
      const splitNode = await resolveParallelSplitNodeFromHistory({
        startNode: plannedStart,
        events,
        runDir: input.runDir,
        branchId: parent.branchId,
      });
      if (splitNode.status === "failure") {
        return {
          status: "failure",
          failure: { status: "failure", failure: splitNode.failure },
        };
      }
      if (!isParallelNode(splitNode.node) || splitNode.node.postContinuation === undefined) {
        return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
      }
      // Direct step branches inside a pending .post split remain unsupported:
      // only a waiting workflow-invocation branch has its resume target
      // reconstructed from completed history without replaying the parent
      // workflow from its declarative start tree.
      for (const child of children) {
        if (!selection.branchIds.has(child.branchId)) {
          continue;
        }
        const branchKey = branchKeyByBranchId.get(child.branchId);
        const match =
          branchKey === undefined
            ? undefined
            : matchPlannedBranch(splitNode.node, branchKey, plannedBranchBasePath(branchKey));
        if (match === undefined || !isWorkflowInvocationNode(match.node)) {
          return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
        }
      }
      const failurePolicy =
        children[0]?.failurePolicy ?? parent.failurePolicy ?? ("fail-fast" as const);
      const completed: Record<string, PlainObject> = {};
      for (const child of children) {
        if (child.status === "done" || child.status === "failed" || child.status === "cancelled") {
          const settlement = branchSettlementForJoin(child, failurePolicy);
          if (settlement === undefined) {
            return { status: "failure", failure: unsupportedPostJoinRetryFailure() };
          }
          completed[child.branchId] = settlement;
        }
      }
      pendingJoins.push({
        parentBranchId: parent.branchId,
        childBranchIds: children.map((child) => child.branchId),
        source: parent.splitSource ?? parent.source,
        failurePolicy,
        postContinuation: splitNode.node.postContinuation,
        completed,
      });
    }
  }

  const queue: QueuedBranch[] = [];
  const resolvedBranchNodes = new Map<
    string,
    | { readonly status: "success"; readonly node: ContinuationResult | undefined }
    | { readonly status: "failure"; readonly failure: Failure }
  >();
  for (const branch of branches) {
    if (!selection.branchIds.has(branch.branchId)) {
      continue;
    }
    if (retryRootParallelNode !== undefined && branch.branchId === rootBranchId) {
      continue;
    }

    if (branch.status === "split" || parentBranchIds.has(branch.branchId)) {
      return {
        status: "failure",
        failure: {
          status: "failure",
          failure: {
            code: "retry_track_split_branch_unsupported",
            message: `Retrying split parent branch ${branch.branchId} is not supported; retry a failed child branch or restart the workflow instead.`,
          },
        },
      };
    }

    branch.status = "queued";
    branch.failure = undefined;
    branch.terminalKind = undefined;
    branch.message = undefined;
    branch.updatedAt = new Date().toISOString();
    if ((input.track as { mode?: unknown })?.mode !== "wait-answered") {
      branch.wait = undefined;
    }
    const branchKey = branchKeyByBranchId.get(branch.branchId);
    let node =
      branchKey === undefined ? undefined : matchPlannedBranch(plannedStart, branchKey)?.node;
    if (node === undefined && branchKey !== undefined) {
      let resolved = resolvedBranchNodes.get(branchKey);
      if (resolved === undefined) {
        resolved = await resolveBranchNodeFromHistory({
          startNode: plannedStart,
          events,
          runDir: input.runDir,
          branchKey,
        });
        resolvedBranchNodes.set(branchKey, resolved);
      }
      if (resolved.status === "failure") {
        return {
          status: "failure",
          failure: { status: "failure", failure: resolved.failure },
        };
      }
      node = resolved.node;
    }
    if (node === undefined) {
      return {
        status: "failure",
        failure: {
          status: "failure",
          failure: {
            code: "retry_track_branch_not_found",
            message: `Retry target branch ${branch.branchId} no longer has a matching workflow branch candidate.`,
          },
        },
      };
    }
    if (branchKey !== undefined) {
      branch.branchKey = branchKey;
      const planPath = numericPlanPath(branchKey);
      if (planPath !== undefined) {
        branch.planPath = planPath;
      }
    }
    queue.push({
      node,
      branch,
      source: branch.splitSource ?? branch.source ?? input.initialSource,
      requireRunnableBranchCandidate: true,
      failurePolicy: branch.failurePolicy ?? "fail-fast",
      ...(branch.parallelGroupId === undefined ? {} : { parallelGroupId: branch.parallelGroupId }),
      ...(branch.parallelConcurrency === undefined
        ? {}
        : { parallelConcurrency: branch.parallelConcurrency }),
    });
  }

  return {
    status: "success",
    branches,
    queue,
    pendingJoins,
    splitOccurred,
  };
}

interface PersistedBranchScheduling {
  readonly failurePolicy: ParallelFailurePolicy;
  readonly parallelGroupId?: string;
  readonly parallelConcurrency?: number;
}

const DEFAULT_BRANCH_SCHEDULING: PersistedBranchScheduling = {
  failurePolicy: "fail-fast",
};

/**
 * Reads the scheduler metadata recorded on each branch's `branch.created`
 * event. `parallelGroupId`/`concurrency` are persisted there by enqueueBranch
 * (the single writer); `RunStateBranch` intentionally omits scheduling
 * metadata, so a retried/wait-answered queue must restore them from the trail
 * or the worker pool silently stops enforcing the group's configured
 * concurrency.
 */
function readBranchSchedulingMetadata(
  events: readonly Event[],
): ReadonlyMap<string, PersistedBranchScheduling> {
  const scheduling = new Map<string, PersistedBranchScheduling>();
  for (const event of events) {
    if (event.type !== "branch.created") continue;
    const branchId = event.payload.branchId;
    if (typeof branchId !== "string") continue;
    const policy = event.payload.failurePolicy;
    const parallelGroupId = event.payload.parallelGroupId;
    const concurrency = event.payload.concurrency;
    scheduling.set(branchId, {
      failurePolicy: policy === "fail-fast" || policy === "all-settled" ? policy : "fail-fast",
      ...(typeof parallelGroupId === "string" ? { parallelGroupId } : {}),
      ...(typeof concurrency === "number" && Number.isInteger(concurrency) && concurrency >= 1
        ? { parallelConcurrency: concurrency }
        : {}),
    });
  }
  return scheduling;
}

function branchStateFromFold(
  branch: RunStateBranch,
  scheduling: PersistedBranchScheduling,
): BranchState {
  return {
    ...branch,
    output: branch.output ?? ({} as PlainObject),
    failurePolicy: scheduling.failurePolicy,
    ...(scheduling.parallelGroupId === undefined
      ? {}
      : { parallelGroupId: scheduling.parallelGroupId }),
    ...(scheduling.parallelConcurrency === undefined
      ? {}
      : { parallelConcurrency: scheduling.parallelConcurrency }),
  };
}

function numericPlanPath(branchKey: string): readonly number[] | undefined {
  const segments = branchKey.split("/");
  if (segments.length === 0) return undefined;
  const path: number[] = [];
  for (const segment of segments) {
    if (!/^\d+$/.test(segment)) return undefined;
    path.push(Number(segment));
  }
  return path;
}

function unsupportedPostJoinRetryFailure(): RunContinuationResult {
  return {
    status: "failure",
    failure: {
      code: "retry_parallel_post_join_unsupported",
      message:
        "Retrying parallel tracks with pending or completed parallel .post joins is not yet supported; restart the workflow instead.",
    },
  };
}

async function selectPersistedBranchesForRetry(
  branches: readonly BranchState[],
  track: RunWorkflowTrackRetryOptions | undefined,
  runDir: string,
): Promise<
  | { readonly status: "success"; readonly branchIds: ReadonlySet<string> }
  | { readonly status: "failure"; readonly failure: RunContinuationResult }
> {
  if (track === undefined) {
    const parentBranchIds = new Set(
      branches
        .map((branch) => branch.parentBranchId)
        .filter((parentBranchId): parentBranchId is string => parentBranchId !== undefined),
    );
    return {
      status: "success",
      branchIds: new Set(
        branches
          .filter(
            (branch) =>
              ["failed", "waiting", "cancelled"].includes(branch.status) &&
              !parentBranchIds.has(branch.branchId),
          )
          .map((branch) => branch.branchId),
      ),
    };
  }

  if (track.mode === "failed-only") {
    if ((track as { readonly branchId?: unknown }).branchId !== undefined) {
      return {
        status: "failure",
        failure: {
          status: "failure",
          failure: {
            code: "retry_track_filter_unsupported",
            message: "Track failed-only retry cannot also specify a branchId.",
          },
        },
      };
    }

    return {
      status: "success",
      branchIds: new Set(
        branches.filter((branch) => branch.status === "failed").map((branch) => branch.branchId),
      ),
    };
  }

  if (track.mode === "wait-answered") {
    const answeredBranchIds = new Set<string>();
    for (const branch of branches) {
      if (branch.status !== "waiting") continue;
      if (await isWaitAnswered(runDir, branch.wait)) {
        answeredBranchIds.add(branch.branchId);
      }
    }
    return { status: "success", branchIds: answeredBranchIds };
  }

  if (track.mode !== "branch") {
    return {
      status: "failure",
      failure: {
        status: "failure",
        failure: {
          code: "retry_track_filter_unsupported",
          message: `Unsupported track retry mode: ${String((track as { readonly mode?: unknown }).mode)}.`,
        },
      },
    };
  }

  if (typeof track.branchId !== "string" || track.branchId.length === 0) {
    return {
      status: "failure",
      failure: {
        status: "failure",
        failure: {
          code: "retry_track_branch_required",
          message: "Track branch retry requires a persisted branchId.",
        },
      },
    };
  }

  const branch = branches.find((candidate) => candidate.branchId === track.branchId);
  if (branch === undefined) {
    return {
      status: "failure",
      failure: {
        status: "failure",
        failure: {
          code: "retry_track_branch_not_found",
          message: `Retry target branch ${track.branchId} was not found in persisted track metadata.`,
        },
      },
    };
  }

  return { status: "success", branchIds: new Set([branch.branchId]) };
}
