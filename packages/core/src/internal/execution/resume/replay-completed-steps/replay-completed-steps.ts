import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, StepNode } from "../../../authoring/step/step.js";
import { isParallelNode, isStepNode } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { runContextStorage } from "../../../run-store/run-context/run-context.js";
import { matchPlannedBranch } from "../../../run-store/run-state/run-state.js";
import {
  nonIdempotentReplayRefusal,
  plannedBranchBasePath,
  readAttemptBranchId,
  replayFailure,
  walkCompletedHistory,
} from "./completed-history-walk.js";

export { nonIdempotentReplayRefusal } from "./completed-history-walk.js";

/**
 * Walks a workflow's `start(...)` continuation forward through its recorded
 * `step.completed` history — trusting each completed prompt/agent step's
 * persisted output rather than recomputing it — until it reaches
 * `targetStepId`. Shared by `replayToFailedStep` (target = the step that
 * failed) and `reattachInProgressStep` (target = a dangling interactive
 * step): both need the identical "replay what already happened" walk: only
 * their handling of the target step once reached differs.
 */
export async function replayCompletedSteps<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly input: PlainObject;
  readonly targetStepId: string;
  readonly runDir: string;
  /**
   * Optional pre-resolved start continuation. When given (e.g. a branch-scoped
   * wait resume that already resolved the branch's node out of a parallel start
   * tree), it is replayed from instead of recomputing `workflow.start(input)`.
   */
  readonly startNode?: ContinuationResult;
  /**
   * Optional branch identity for a nested parallel produced dynamically by a
   * completed step's `do` returning `parallel()/[]`. When the completed history
   * leaves the walker at that parallel node, its recorded branch is selected
   * by branchKey instead of failing as step-id drift.
   */
  readonly targetBranchKey?: string;
}): Promise<
  | { readonly status: "success"; readonly node: StepNode }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const walked = await walkCompletedHistory({
    startNode: options.startNode ?? options.workflow.start(options.input as TInput),
    events: options.events,
    runDir: options.runDir,
    targetStepId: options.targetStepId,
    ...(options.targetBranchKey === undefined ? {} : { targetBranchKey: options.targetBranchKey }),
  });
  if (walked.status === "failure") {
    return walked;
  }

  let node = walked.node;
  if (
    !(isStepNode(node) && node.config.id === options.targetStepId) &&
    options.targetBranchKey !== undefined
  ) {
    const matchedBranchNode = walked.branchNodes.get(options.targetBranchKey);
    if (matchedBranchNode !== undefined) {
      node = matchedBranchNode;
    } else if (isParallelNode(node)) {
      const match = matchPlannedBranch(
        node,
        options.targetBranchKey,
        plannedBranchBasePath(options.targetBranchKey),
      );
      if (match !== undefined) {
        node = match.node;
      }
    }
  }

  if (!isStepNode(node) || node.config.id !== options.targetStepId) {
    return {
      status: "failure",
      failure: replayFailure(
        "resume_step_id_drift",
        `Target step ${options.targetStepId} is not the next live step.`,
      ),
    };
  }

  // Re-entering the target step re-executes its do phase. When that phase is
  // explicitly non-idempotent and the trail shows the step already failed an
  // attempt, replay must refuse rather than silently run it again.
  const nonIdempotentRefusal = nonIdempotentReplayRefusal({
    node,
    events: options.events,
    stepId: options.targetStepId,
  });
  if (nonIdempotentRefusal) {
    return { status: "failure", failure: nonIdempotentRefusal };
  }

  return { status: "success", node };
}

/**
 * Resolves a nested branch node produced dynamically by a completed step's
 * `do` returning `parallel()/[]` (or a continuation array). The declarative
 * start tree cannot name such a branch, so completed history is replayed to
 * the parallel node and matched by the branch's recorded branchKey. Returns
 * undefined when the branch cannot be matched (caller reports the branch
 * not-found failure).
 */
export async function resolveBranchNodeFromHistory(options: {
  readonly startNode: ContinuationResult;
  readonly events: readonly Event[];
  readonly runDir: string;
  readonly branchKey: string;
}): Promise<
  | { readonly status: "success"; readonly node: ContinuationResult | undefined }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const walked = await walkCompletedHistory({
    startNode: options.startNode,
    events: options.events,
    runDir: options.runDir,
    targetBranchKey: options.branchKey,
  });
  if (walked.status === "failure") {
    return walked;
  }
  // Branch resolution replays completed ancestor `do` phases to rebuild a
  // dynamic parallel node. Replay mutations are never persisted, and the live
  // branches that run next must see the durable state rather than replay-left
  // in-memory mutations.
  const runContext = runContextStorage.getStore();
  if (runContext !== undefined) {
    await runContext.state.hydratePersisted();
    await runContext.globalState.hydratePersisted();
  }
  const registeredNode = walked.branchNodes.get(options.branchKey);
  if (registeredNode !== undefined) {
    return { status: "success", node: registeredNode };
  }
  const match = matchPlannedBranch(
    walked.node,
    options.branchKey,
    plannedBranchBasePath(options.branchKey),
  );
  return { status: "success", node: match?.node };
}

/**
 * Reads the recorded branch key for the branch that executed `stepId`, from
 * the step's branch-decorated events and the branch's `branch.created` event.
 * Used by resume/retry/wait callers so replay can target a dynamic nested
 * branch by its persisted branch identity instead of guessing from the start
 * tree.
 */
export function recordedBranchKeyForStep(
  events: readonly Event[],
  stepId: string,
): string | undefined {
  let branchId: string | undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.stepId !== stepId) continue;
    const candidate = readAttemptBranchId(event);
    if (candidate !== undefined) {
      branchId = candidate;
      break;
    }
  }
  if (branchId === undefined) {
    return undefined;
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "branch.created" || event.payload.branchId !== branchId) continue;
    return typeof event.payload.branchKey === "string" ? event.payload.branchKey : undefined;
  }
  return undefined;
}
