import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isStepNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import type {
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import {
  branchContainer,
  branchHasChildBranches,
  type CompletedStepAttempt,
  type CompletedWalkContext,
  isStrictDescendantBranch,
  joinParallel,
  type PendingParallelJoin,
  pairCompletedStepAttempts,
  parallelBranchMatchForAttempt,
  readAttemptBranchId,
  readBranchKeys,
  readBranchRecords,
  readParallelBranchOutput,
  replayCompletedStepNode,
  replayFailure,
} from "./completed-history-support.js";
import {
  createReplayInvocationState,
  type ReplayInvocationState,
  settleReplayContinuation,
  snapshotReplayInvocationState,
} from "./invocation-frame-replay.js";
import {
  attemptInWorkflowScope,
  isBranchTargetAncestor,
  registerContainerChildren,
  resolveTargetBranch,
} from "./replay-target-branch.js";

export {
  nonIdempotentReplayRefusal,
  plannedBranchBasePath,
  readAttemptBranchId,
  replayFailure,
} from "./completed-history-support.js";

export async function walkCompletedHistory(options: {
  readonly startNode: ContinuationResult;
  readonly events: readonly Event[];
  readonly runDir: string;
  readonly initialWorkflowContext: WorkflowInvocationContext;
  readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
  readonly rootWorkflowId: string;
  readonly targetStepId?: string;
  readonly targetBranchId?: string;
  readonly targetBranchKey?: string;
  readonly stopAtBranchKey?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult;
      readonly branchNodes: Map<string, ContinuationResult>;
      readonly branchContexts: ReadonlyMap<string, WorkflowInvocationContext>;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
      readonly targetBranchKey?: string;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const completedAttempts = pairCompletedStepAttempts(options.events);
  const branchKeyByBranchId = readBranchKeys(options.events);
  const branchRecords = readBranchRecords(options.events);
  const branchNodes = new Map<string, ContinuationResult>();
  const branchContexts = new Map<string, WorkflowInvocationContext>();
  const state = createReplayInvocationState({
    context: options.initialWorkflowContext,
    ...(options.initialInvocationFrames === undefined
      ? {}
      : { frames: options.initialInvocationFrames }),
  });
  const completedBranchIds = new Set<string>();
  for (const attempt of completedAttempts) {
    const branchId = readAttemptBranchId(attempt.completedEvent);
    if (branchId !== undefined) {
      completedBranchIds.add(branchId);
    }
  }
  const targetBranch = resolveTargetBranch({
    events: options.events,
    branchRecords,
    ...(options.targetStepId === undefined ? {} : { targetStepId: options.targetStepId }),
    ...(options.targetBranchId === undefined ? {} : { targetBranchId: options.targetBranchId }),
    ...(options.targetBranchKey === undefined ? {} : { targetBranchKey: options.targetBranchKey }),
  });
  const targetBranchId = targetBranch.branchId;
  for (const record of branchRecords.values()) {
    // A nested branch record with child branches but no completed step attempt
    // on that branch split directly from a non-step continuation (for example
    // a workflow invocation whose start returns parallel()). Replay cannot
    // reconstruct that split from completed steps, so refuse explicitly when
    // the target being resolved is inside that nested branch. A completed
    // nested invocation branch that is only a sibling of the target must not
    // poison recovery of an unrelated retry/continue target.
    if (record.parentBranchId === undefined) {
      continue;
    }
    if (!branchHasChildBranches(branchRecords, record.branchId)) {
      continue;
    }
    if (completedBranchIds.has(record.branchId)) {
      continue;
    }
    if (
      !isBranchTargetAncestor({
        branchId: record.branchId,
        ...(targetBranchId === undefined ? {} : { targetBranchId }),
        branchRecords,
      })
    ) {
      continue;
    }
    return {
      status: "failure",
      failure: replayFailure(
        "resume_nested_branch_unsupported",
        `Completed branch ${record.branchId} splits into nested branches through a continuation replay cannot reconstruct.`,
      ),
    };
  }

  const context: CompletedWalkContext = {
    allAttempts: completedAttempts,
    events: options.events,
    runDir: options.runDir,
    branchRecords,
    branchKeyByBranchId,
    branchNodes,
    branchContexts,
    consumed: new Set<number>(),
    rootWorkflowId: options.rootWorkflowId,
    ...(targetBranchId === undefined ? {} : { targetBranchId }),
    ...(options.stopAtBranchKey === undefined ? {} : { stopAtBranchKey: options.stopAtBranchKey }),
  };

  const startContainer = branchContainer(options.startNode);
  if (startContainer !== undefined) {
    registerContainerChildren({
      container: startContainer,
      basePath: [0],
      state,
      context,
    });
  }

  const walked = await walkAttempts({
    startNode: options.startNode,
    attempts: completedAttempts,
    context,
    state,
    containerBasePath: [0],
  });
  if (walked.status === "failure") {
    return walked;
  }
  const snapshot = snapshotReplayInvocationState(state);
  return {
    status: "success",
    node: walked.node,
    branchNodes,
    branchContexts,
    invocationFrames: snapshot.invocationFrames,
    workflowContext: snapshot.workflowContext,
    ...(targetBranch.branchKey === undefined ? {} : { targetBranchKey: targetBranch.branchKey }),
  };
}

async function walkAttempts(options: {
  readonly startNode: ContinuationResult;
  readonly attempts: readonly CompletedStepAttempt[];
  readonly context: CompletedWalkContext;
  readonly state: ReplayInvocationState;
  readonly containerBasePath: readonly number[];
}): Promise<
  | { readonly status: "success"; readonly node: ContinuationResult }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const { context, state } = options;
  let node: ContinuationResult = options.startNode;
  let containerBasePath = options.containerBasePath;
  let pendingParallel: PendingParallelJoin | undefined;
  const registerJoinEntryNode = (
    ownerBranchId: string | undefined,
    joinedNode: ContinuationResult,
  ) => {
    if (ownerBranchId === undefined) {
      return;
    }
    for (const record of context.branchRecords.values()) {
      if (
        record.parentBranchId === ownerBranchId &&
        record.joinContinuation === true &&
        record.branchKey !== undefined
      ) {
        context.branchNodes.set(record.branchKey, joinedNode);
        context.branchContexts.set(record.branchKey, state.current);
      }
    }
  };
  const stopRequested = (): boolean =>
    context.stopAtBranchKey !== undefined && context.branchNodes.has(context.stopAtBranchKey);
  const settle = async (): Promise<
    { readonly status: "success" } | { readonly status: "failure"; readonly failure: Failure }
  > => {
    const settled = await settleReplayContinuation({ node, state });
    if (settled.status === "failure") {
      return settled;
    }
    node = settled.node;
    const container = branchContainer(node);
    if (container !== undefined) {
      registerContainerChildren({ container, basePath: containerBasePath, state, context });
    }
    return { status: "success" };
  };
  const joinPendingParallel = async (pending: PendingParallelJoin): Promise<ContinuationResult> => {
    const joined = await joinParallel(pending);
    if (pending.container.postContinuation === undefined && state.frames.length > 0) {
      return {
        kind: "done",
        output: { status: "completed", branches: pending.branches },
      };
    }
    return joined;
  };

  if (stopRequested()) {
    return { status: "success", node };
  }

  for (const attempt of options.attempts) {
    if (context.consumed.has(attempt.completedEventIndex)) {
      continue;
    }
    const settledBefore = await settle();
    if (settledBefore.status === "failure") {
      return settledBefore;
    }
    if (stopRequested()) {
      return { status: "success", node };
    }
    const { completedEvent } = attempt;

    // A completed parallel fan-out is part of the continuation history even
    // though its branch steps are not on the linear post-join path. Consume
    // each branch's recorded output, then replay the post continuation so the
    // walk can continue from the joined step.
    while (true) {
      if (pendingParallel !== undefined) {
        const match = parallelBranchMatchForAttempt(
          pendingParallel.node,
          completedEvent,
          context.branchKeyByBranchId,
        );
        if (match !== undefined) {
          const folded = await foldParallelBranch({
            match,
            attempt,
            context,
            state,
          });
          if (folded.status === "failure") {
            return folded;
          }
          pendingParallel.branches[match.branchId] = folded.output;
          break;
        }

        node = await joinPendingParallel(pendingParallel);
        registerJoinEntryNode(pendingParallel.ownerBranchId, node);
        pendingParallel = undefined;
        const joinedSettled = await settle();
        if (joinedSettled.status === "failure") {
          return joinedSettled;
        }
        if (stopRequested()) {
          return { status: "success", node };
        }
        continue;
      }

      const container = branchContainer(node);
      if (container === undefined) {
        break;
      }

      const match = parallelBranchMatchForAttempt(
        node,
        completedEvent,
        context.branchKeyByBranchId,
      );
      if (match === undefined) {
        const joined = await joinParallel({ node, container, branches: {} });
        if (joined === node) {
          return {
            status: "failure",
            failure: replayFailure(
              "resume_step_id_drift",
              "Completed history continues after the current workflow reaches done.",
            ),
          };
        }
        const attemptedBranchId = readAttemptBranchId(completedEvent);
        const ownerBranchId =
          attemptedBranchId === undefined
            ? undefined
            : context.branchRecords.get(attemptedBranchId)?.parentBranchId;
        registerJoinEntryNode(ownerBranchId, joined);
        node = joined;
        const joinedSettled = await settle();
        if (joinedSettled.status === "failure") {
          return joinedSettled;
        }
        if (stopRequested()) {
          return { status: "success", node };
        }
        continue;
      }

      const folded = await foldParallelBranch({
        match,
        attempt,
        context,
        state,
      });
      if (folded.status === "failure") {
        return folded;
      }
      const ownerBranchId = context.branchRecords.get(match.branchId)?.parentBranchId;
      pendingParallel = {
        node,
        container,
        branches: { [match.branchId]: folded.output },
        ...(ownerBranchId === undefined ? {} : { ownerBranchId }),
      };
      break;
    }

    if (pendingParallel !== undefined) {
      continue;
    }

    if (!isStepNode(node)) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_step_id_drift",
          "Completed history continues after the current workflow reaches done.",
        ),
      };
    }

    if (node.config.id !== completedEvent.stepId) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_step_id_drift",
          `Expected completed step ${node.config.id} but found ${completedEvent.stepId ?? "<missing>"}.`,
        ),
      };
    }
    if (!attemptInWorkflowScope(completedEvent, state, context.rootWorkflowId)) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_step_id_drift",
          `Expected completed step ${node.config.id} in workflow ${state.current.workflowId} but found it in ${completedEvent.workflowId}.`,
        ),
      };
    }

    const replayed = await replayCompletedStepNode({
      node,
      attempt,
      events: context.events,
      runDir: context.runDir,
    });
    if (replayed.status === "failure") {
      return replayed;
    }
    node = replayed.node;
    const branchId = readAttemptBranchId(completedEvent);
    containerBasePath = (branchId === undefined
      ? undefined
      : context.branchRecords.get(branchId)?.planPath) ?? [0];
    const container = branchContainer(node);
    if (container !== undefined) {
      registerContainerChildren({ container, basePath: containerBasePath, state, context });
    }
    if (stopRequested()) {
      return { status: "success", node };
    }
  }

  if (pendingParallel !== undefined) {
    node = await joinPendingParallel(pendingParallel);
    registerJoinEntryNode(pendingParallel.ownerBranchId, node);
    const joinedSettled = await settle();
    if (joinedSettled.status === "failure") {
      return joinedSettled;
    }
  } else {
    const finalSettled = await settle();
    if (finalSettled.status === "failure") {
      return finalSettled;
    }
  }

  return { status: "success", node };
}

function branchOutputOptions(
  match: { readonly branchId: string; readonly node: ContinuationResult },
  context: CompletedWalkContext,
): { readonly workflowInvocation: boolean; readonly failurePolicy: "fail-fast" | "all-settled" } {
  const record = context.branchRecords.get(match.branchId);
  return {
    workflowInvocation: isWorkflowInvocationNode(match.node),
    failurePolicy: record?.failurePolicy ?? "fail-fast",
  };
}

async function foldParallelBranch(options: {
  readonly match: { readonly branchId: string; readonly node: ContinuationResult };
  readonly attempt: CompletedStepAttempt;
  readonly context: CompletedWalkContext;
  readonly state: ReplayInvocationState;
}): Promise<
  | { readonly status: "success"; readonly output: PlainObject }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const { match, attempt, context, state } = options;
  const branchId = match.branchId;
  if (branchHasChildBranches(context.branchRecords, branchId)) {
    if (!isStepNode(match.node) && !isWorkflowInvocationNode(match.node)) {
      if (
        !isBranchTargetAncestor({
          branchId,
          ...(context.targetBranchId === undefined
            ? {}
            : { targetBranchId: context.targetBranchId }),
          branchRecords: context.branchRecords,
        })
      ) {
        const recordedOutput = await readParallelBranchOutput(
          context.events,
          branchId,
          attempt.completedEvent,
          branchOutputOptions(match, context),
        );
        if (!recordedOutput) {
          return {
            status: "failure",
            failure: replayFailure(
              "resume_missing_step_output",
              `Completed parallel branch ${branchId} has no recorded output to resume from.`,
            ),
          };
        }
        return { status: "success", output: recordedOutput };
      }
      return {
        status: "failure",
        failure: replayFailure(
          "resume_nested_branch_unsupported",
          `Completed branch ${branchId} splits into nested branches through a continuation replay cannot reconstruct.`,
        ),
      };
    }
    const targetInsideBranch = isBranchTargetAncestor({
      branchId,
      ...(context.targetBranchId === undefined ? {} : { targetBranchId: context.targetBranchId }),
      branchRecords: context.branchRecords,
    });
    if (isWorkflowInvocationNode(match.node) && !targetInsideBranch) {
      const recordedOutput = await readParallelBranchOutput(
        context.events,
        branchId,
        attempt.completedEvent,
        branchOutputOptions(match, context),
      );
      if (!recordedOutput) {
        return {
          status: "failure",
          failure: replayFailure(
            "resume_missing_step_output",
            `Completed parallel branch ${branchId} has no recorded output to resume from.`,
          ),
        };
      }
      return { status: "success", output: recordedOutput };
    }
    const basePath = context.branchRecords.get(branchId)?.planPath ?? [0];
    const branchState = createReplayInvocationState({ context: state.current });
    let nestedStart: ContinuationResult;
    if (isStepNode(match.node)) {
      const replayed = await replayCompletedStepNode({
        node: match.node,
        attempt,
        events: context.events,
        runDir: context.runDir,
      });
      if (replayed.status === "failure") {
        return replayed;
      }
      nestedStart = replayed.node;
    } else {
      const settledInvocation = await settleReplayContinuation({
        node: match.node,
        state: branchState,
      });
      if (settledInvocation.status === "failure") {
        return settledInvocation;
      }
      nestedStart = settledInvocation.node;
    }
    const nestedContainer = branchContainer(nestedStart);
    if (nestedContainer === undefined) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_nested_branch_unsupported",
          `Completed branch ${branchId} has nested branch records but its replayed continuation has no branch candidates.`,
        ),
      };
    }
    registerContainerChildren({
      container: nestedContainer,
      basePath,
      state: branchState,
      context,
    });
    const descendants = context.allAttempts.filter(
      (candidate) =>
        !context.consumed.has(candidate.completedEventIndex) &&
        isStrictDescendantBranch(
          readAttemptBranchId(candidate.completedEvent),
          branchId,
          context.branchRecords,
        ),
    );
    const nestedWalk = await walkAttempts({
      startNode: nestedStart,
      attempts: descendants,
      context,
      state: branchState,
      containerBasePath: basePath,
    });
    if (nestedWalk.status === "failure") {
      return nestedWalk;
    }
    const joinBranch = [...context.branchRecords.values()].find(
      (record) =>
        record.parentBranchId === branchId &&
        record.joinContinuation === true &&
        record.branchKey !== undefined,
    );
    if (joinBranch?.branchKey !== undefined) {
      context.branchNodes.set(joinBranch.branchKey, nestedWalk.node);
    }
    for (const descendant of descendants) {
      context.consumed.add(descendant.completedEventIndex);
    }
  }

  const recordedOutput = await readParallelBranchOutput(
    context.events,
    branchId,
    attempt.completedEvent,
    branchOutputOptions(match, context),
  );
  if (!recordedOutput) {
    return {
      status: "failure",
      failure: replayFailure(
        "resume_missing_step_output",
        `Completed parallel branch ${branchId} has no recorded output to resume from.`,
      ),
    };
  }
  return { status: "success", output: recordedOutput };
}
