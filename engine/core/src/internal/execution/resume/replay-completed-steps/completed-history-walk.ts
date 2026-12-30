import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isStepNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import {
  type BranchRecord,
  branchContainer,
  branchHasChildBranches,
  type CompletedStepAttempt,
  type CompletedWalkContext,
  isStrictDescendantBranch,
  joinParallel,
  type PendingParallelJoin,
  pairCompletedStepAttempts,
  pairStepAttempts,
  parallelBranchMatchForAttempt,
  readAttemptBranchId,
  readBranchKeys,
  readBranchRecords,
  readParallelBranchOutput,
  registerParallelBranchNodes,
  replayCompletedStepNode,
  replayFailure,
} from "./completed-history-support.js";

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
  readonly targetStepId?: string;
  readonly targetBranchId?: string;
  readonly targetBranchKey?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult;
      readonly branchNodes: Map<string, ContinuationResult>;
      readonly targetBranchKey?: string;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const completedAttempts = pairCompletedStepAttempts(options.events);
  const branchKeyByBranchId = readBranchKeys(options.events);
  const branchRecords = readBranchRecords(options.events);
  const branchNodes = new Map<string, ContinuationResult>();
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
    consumed: new Set<number>(),
    ...(targetBranchId === undefined ? {} : { targetBranchId }),
  };

  const startContainer = branchContainer(options.startNode);
  if (startContainer !== undefined) {
    registerParallelBranchNodes(startContainer.children, [0], branchNodes);
  }

  const walked = await walkAttempts({
    startNode: options.startNode,
    attempts: completedAttempts,
    context,
  });
  if (walked.status === "failure") {
    return walked;
  }
  return {
    status: "success",
    node: walked.node,
    branchNodes,
    ...(targetBranch.branchKey === undefined ? {} : { targetBranchKey: targetBranch.branchKey }),
  };
}

function resolveTargetBranch(options: {
  readonly events: readonly Event[];
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
  readonly targetStepId?: string;
  readonly targetBranchId?: string;
  readonly targetBranchKey?: string;
}): { readonly branchId?: string; readonly branchKey?: string } {
  const { branchRecords, targetBranchId, targetBranchKey, targetStepId } = options;
  let resolved: { readonly branchId?: string; readonly branchKey?: string } = {};
  if (targetBranchId !== undefined) {
    const record = branchRecords.get(targetBranchId);
    resolved =
      record === undefined
        ? {
            branchId: targetBranchId,
            ...(targetBranchKey === undefined ? {} : { branchKey: targetBranchKey }),
          }
        : {
            branchId: record.branchId,
            ...(record.branchKey === undefined
              ? targetBranchKey === undefined
                ? {}
                : { branchKey: targetBranchKey }
              : { branchKey: record.branchKey }),
          };
  } else if (targetBranchKey !== undefined) {
    for (const record of branchRecords.values()) {
      if (record.branchKey === targetBranchKey) {
        resolved = { branchId: record.branchId, branchKey: targetBranchKey };
        break;
      }
    }
    if (resolved.branchId === undefined) {
      resolved = { branchKey: targetBranchKey };
    }
  }
  if (resolved.branchId === undefined && targetStepId !== undefined) {
    resolved = latestAttemptBranchIdentity(options.events, branchRecords, targetStepId);
  }
  if (
    targetBranchId === undefined &&
    targetStepId !== undefined &&
    resolved.branchId !== undefined &&
    !branchSubtreeHasAttemptForStep(options.events, branchRecords, resolved.branchId, targetStepId)
  ) {
    const attemptIdentity = latestAttemptBranchIdentity(
      options.events,
      branchRecords,
      targetStepId,
    );
    if (attemptIdentity.branchId !== undefined) {
      resolved = attemptIdentity;
    }
  }
  return resolved;
}

function latestAttemptBranchIdentity(
  events: readonly Event[],
  branchRecords: ReadonlyMap<string, BranchRecord>,
  stepId: string,
): { readonly branchId?: string; readonly branchKey?: string } {
  let branchId: string | undefined;
  for (const attempt of pairStepAttempts(events)) {
    if (attempt.stepId !== stepId) continue;
    // The latest attempt for this step id decides the identity: an undecorated
    // latest attempt must not inherit an unrelated older attempt's branch
    // identity (duplicate step ids across parallel branches).
    branchId =
      (attempt.terminalEvent === undefined
        ? undefined
        : readAttemptBranchId(attempt.terminalEvent)) ?? readAttemptBranchId(attempt.startedEvent);
  }
  if (branchId === undefined) {
    return {};
  }
  const branchKey = branchRecords.get(branchId)?.branchKey;
  return { branchId, ...(branchKey === undefined ? {} : { branchKey }) };
}

function branchSubtreeHasAttemptForStep(
  events: readonly Event[],
  branchRecords: ReadonlyMap<string, BranchRecord>,
  branchId: string,
  stepId: string,
): boolean {
  return events.some((event) => {
    if (event.stepId !== stepId) return false;
    const eventBranchId = readAttemptBranchId(event);
    return (
      eventBranchId === branchId || isStrictDescendantBranch(eventBranchId, branchId, branchRecords)
    );
  });
}

function isBranchTargetAncestor(options: {
  readonly branchId: string;
  readonly targetBranchId?: string;
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
}): boolean {
  const { targetBranchId, branchRecords } = options;
  if (targetBranchId === undefined) {
    return false;
  }
  return (
    options.branchId === targetBranchId ||
    isStrictDescendantBranch(targetBranchId, options.branchId, branchRecords)
  );
}

async function walkAttempts(options: {
  readonly startNode: ContinuationResult;
  readonly attempts: readonly CompletedStepAttempt[];
  readonly context: CompletedWalkContext;
}): Promise<
  | { readonly status: "success"; readonly node: ContinuationResult }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const { context } = options;
  let node: ContinuationResult = options.startNode;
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
      }
    }
  };

  for (const attempt of options.attempts) {
    if (context.consumed.has(attempt.completedEventIndex)) {
      continue;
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
          const folded = await foldParallelBranch({ match, attempt, context });
          if (folded.status === "failure") {
            return folded;
          }
          pendingParallel.branches[match.branchId] = folded.output;
          break;
        }

        node = await joinParallel(pendingParallel);
        registerJoinEntryNode(pendingParallel.ownerBranchId, node);
        pendingParallel = undefined;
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
        continue;
      }

      const folded = await foldParallelBranch({ match, attempt, context });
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
    const container = branchContainer(node);
    if (container !== undefined) {
      const branchId = readAttemptBranchId(completedEvent);
      const basePath = (branchId === undefined
        ? undefined
        : context.branchRecords.get(branchId)?.planPath) ?? [0];
      registerParallelBranchNodes(container.children, basePath, context.branchNodes);
    }
  }

  if (pendingParallel !== undefined) {
    node = await joinParallel(pendingParallel);
    registerJoinEntryNode(pendingParallel.ownerBranchId, node);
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
}): Promise<
  | { readonly status: "success"; readonly output: PlainObject }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const { match, attempt, context } = options;
  const branchId = match.branchId;
  if (branchHasChildBranches(context.branchRecords, branchId)) {
    if (!isStepNode(match.node)) {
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
    const replayed = await replayCompletedStepNode({
      node: match.node,
      attempt,
      events: context.events,
      runDir: context.runDir,
    });
    if (replayed.status === "failure") {
      return replayed;
    }
    const nestedContainer = branchContainer(replayed.node);
    if (nestedContainer === undefined) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_nested_branch_unsupported",
          `Completed branch ${branchId} has nested branch records but its replayed continuation has no branch candidates.`,
        ),
      };
    }
    const basePath = context.branchRecords.get(branchId)?.planPath ?? [0];
    registerParallelBranchNodes(nestedContainer.children, basePath, context.branchNodes);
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
      startNode: replayed.node,
      attempts: descendants,
      context,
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
