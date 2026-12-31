import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, StepNode } from "../../../authoring/step/step.js";
import { isParallelNode, isStepNode } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { runContextStorage } from "../../../run-store/run-context/run-context.js";
import { matchPlannedBranch } from "../../../run-store/run-state/run-state.js";
import {
  rootInvocationContextForWorkflow,
  type SplitPostStage,
  type WorkflowInvocationContext,
  type WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import { branchSplitReplayEvents } from "./branch-replay-events.js";
import {
  type PairedStepAttempt,
  pairStepAttempts,
  readBranchKeys,
} from "./completed-history-support.js";
import {
  nonIdempotentReplayRefusal,
  plannedBranchBasePath,
  readAttemptBranchId,
  replayFailure,
  walkCompletedHistory,
} from "./completed-history-walk.js";
import { replaySplitPostStages } from "./invocation-frame-replay.js";

export { branchScopedReplayEvents } from "./branch-replay-events.js";
export {
  nonIdempotentReplayRefusal,
  plannedBranchBasePath,
  readAttemptBranchId,
} from "./completed-history-walk.js";
export {
  createReplayInvocationState,
  type ReplayInvocationState,
  settleReplayContinuation,
} from "./invocation-frame-replay.js";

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
   * Optional persisted branch id of the actual target attempt (from the
   * pending wait event or the failing/cancelled attempt's own event). When
   * given it takes precedence over `targetBranchKey` so a same-id sibling
   * branch cannot mis-scope nested-branch replay or refusal.
   */
  readonly targetBranchId?: string;
  /**
   * Optional branch identity for a nested parallel produced dynamically by a
   * completed step's `do` returning `parallel()/[]`. When the completed history
   * leaves the walker at that parallel node, its recorded branch is selected
   * by branchKey instead of failing as step-id drift.
   */
  readonly targetBranchKey?: string;
  /** Reconstructed invocation frame stack when replay starts inside a branch. */
  readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
  /** Reconstructed current workflow context when replay starts inside a branch. */
  readonly initialWorkflowContext?: WorkflowInvocationContext;
}): Promise<
  | {
      readonly status: "success";
      readonly node: StepNode;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const walked = await walkCompletedHistory({
    startNode: options.startNode ?? options.workflow.start(options.input as TInput),
    events: options.events,
    runDir: options.runDir,
    targetStepId: options.targetStepId,
    initialWorkflowContext:
      options.initialWorkflowContext ?? rootInvocationContextForWorkflow(options.workflow),
    ...(options.initialInvocationFrames === undefined
      ? {}
      : { initialInvocationFrames: options.initialInvocationFrames }),
    rootWorkflowId: options.workflow.id,
    ...(options.targetBranchId === undefined ? {} : { targetBranchId: options.targetBranchId }),
    ...(options.targetBranchKey === undefined ? {} : { targetBranchKey: options.targetBranchKey }),
  });
  if (walked.status === "failure") {
    return walked;
  }

  const targetBranchKey = walked.targetBranchKey ?? options.targetBranchKey;
  let node = walked.node;
  if (
    !(isStepNode(node) && node.config.id === options.targetStepId) &&
    targetBranchKey !== undefined
  ) {
    const matchedBranchNode = walked.branchNodes.get(targetBranchKey);
    if (matchedBranchNode !== undefined) {
      node = matchedBranchNode;
    } else if (isParallelNode(node)) {
      const match = matchPlannedBranch(
        node,
        targetBranchKey,
        plannedBranchBasePath(targetBranchKey),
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

  return {
    status: "success",
    node,
    invocationFrames: walked.invocationFrames,
    workflowContext: walked.workflowContext,
  };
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
  readonly initialWorkflowContext: WorkflowInvocationContext;
  readonly rootWorkflowId?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult | undefined;
      readonly branchWorkflowContext?: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const walked = await walkCompletedHistory({
    startNode: options.startNode,
    events: options.events,
    runDir: options.runDir,
    initialWorkflowContext: options.initialWorkflowContext,
    rootWorkflowId: options.rootWorkflowId ?? options.initialWorkflowContext.workflowId,
    targetBranchKey: options.branchKey,
    stopAtBranchKey: options.branchKey,
  });
  if (walked.status === "failure") {
    return walked;
  }
  await hydrateAfterHistoryReplay();
  const registeredNode = walked.branchNodes.get(options.branchKey);
  if (registeredNode !== undefined) {
    return {
      status: "success",
      node: registeredNode,
      ...(walked.branchContexts.get(options.branchKey) === undefined
        ? {}
        : { branchWorkflowContext: walked.branchContexts.get(options.branchKey) }),
    };
  }
  const match = matchPlannedBranch(
    walked.node,
    options.branchKey,
    plannedBranchBasePath(options.branchKey),
  );
  return {
    status: "success",
    node: match?.node,
    ...(match === undefined ? {} : { branchWorkflowContext: walked.workflowContext }),
  };
}

/**
 * Resolves the continuation node a completed step produced for `branchId`'s
 * own history — for example the dynamic `parallel(...).post(...)` node a
 * branch split from — by replaying only that branch's completed steps from
 * `startNode`. Sibling and descendant branch events are filtered out so the
 * split node is reconstructed with its post continuation intact instead of
 * being joined or consumed by child attempts.
 */
export async function resolveParallelSplitNodeFromHistory(options: {
  readonly startNode: ContinuationResult;
  readonly events: readonly Event[];
  readonly runDir: string;
  readonly branchId: string;
  readonly initialWorkflowContext: WorkflowInvocationContext;
  readonly rootWorkflowId?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult;
      readonly splitPostStages: readonly SplitPostStage[];
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const walked = await walkCompletedHistory({
    startNode: options.startNode,
    events: branchSplitReplayEvents(options.events, options.branchId),
    runDir: options.runDir,
    initialWorkflowContext: options.initialWorkflowContext,
    rootWorkflowId: options.rootWorkflowId ?? options.initialWorkflowContext.workflowId,
  });
  if (walked.status === "failure") {
    return walked;
  }
  await hydrateAfterHistoryReplay();
  return {
    status: "success",
    node: walked.node,
    invocationFrames: walked.invocationFrames,
    splitPostStages: replaySplitPostStages({
      node: walked.node,
      state: {
        frames: [...walked.invocationFrames],
        current: walked.workflowContext,
      },
    }),
  };
}

async function hydrateAfterHistoryReplay(): Promise<void> {
  // Branch resolution replays completed ancestor `do` phases to rebuild a
  // dynamic parallel node. Replay mutations are never persisted, and the live
  // branches that run next must see the durable state rather than replay-left
  // in-memory mutations.
  const runContext = runContextStorage.getStore();
  if (runContext !== undefined) {
    await runContext.state.hydratePersisted();
    await runContext.globalState.hydratePersisted();
  }
}

/** Persisted branch identity of a recorded attempt, when one exists. */
export interface AttemptBranchIdentity {
  readonly branchId?: string;
  readonly branchKey?: string;
}

/**
 * Persisted branch identity of the attempt that owns `event` at
 * `events[eventIndex]`. A branch-decorated event (split wait, cancellation, or
 * step/attempt failure) supplies its own branchId; otherwise the attempt
 * pairing identifies that attempt's `step.started` (or the active attempt
 * containing a legacy non-terminal event such as a wait). Branch identity is
 * never inferred from an unrelated same-step-id event on another parallel
 * branch.
 */
export function recordedBranchIdentityForAttempt(options: {
  readonly events: readonly Event[];
  readonly event: Event;
  readonly eventIndex: number;
}): AttemptBranchIdentity {
  const { events, event, eventIndex } = options;
  let branchId = readAttemptBranchId(event);
  if (branchId === undefined) {
    branchId = pairedAttemptBranchId(events, event, eventIndex);
  }
  if (branchId === undefined) {
    return {};
  }
  const branchKey = recordedBranchKeyForBranchId(events, branchId);
  return { branchId, ...(branchKey === undefined ? {} : { branchKey }) };
}

/** Persisted branchKey for one branchId from its `branch.created` event. */
export function recordedBranchKeyForBranchId(
  events: readonly Event[],
  branchId: string,
): string | undefined {
  return readBranchKeys(events).get(branchId);
}

function pairedAttemptBranchId(
  events: readonly Event[],
  event: Event,
  eventIndex: number,
): string | undefined {
  const attempts = pairStepAttempts(events);
  if (
    event.type === "step.failed" ||
    event.type === "step.completed" ||
    event.type === "step.cancelled"
  ) {
    const paired = attempts.find((attempt) => attempt.terminalEventIndex === eventIndex);
    return paired === undefined ? undefined : readAttemptBranchId(paired.startedEvent);
  }
  if (event.stepId === undefined || event.type === "step.started") {
    return undefined;
  }
  let containing: PairedStepAttempt | undefined;
  for (const attempt of attempts) {
    if (attempt.stepId !== event.stepId) continue;
    if (attempt.startedEventIndex >= eventIndex) continue;
    if (attempt.terminalEventIndex !== undefined && attempt.terminalEventIndex <= eventIndex) {
      continue;
    }
    if (containing === undefined || attempt.startedEventIndex > containing.startedEventIndex) {
      containing = attempt;
    }
  }
  return containing === undefined ? undefined : readAttemptBranchId(containing.startedEvent);
}
