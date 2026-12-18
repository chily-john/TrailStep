import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isStepNode } from "../../../authoring/step/step.js";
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
  readonly targetBranchKey?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult;
      readonly branchNodes: Map<string, ContinuationResult>;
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
  const targetBranchId = resolveTargetBranchId({
    events: options.events,
    branchRecords,
    ...(options.targetStepId === undefined ? {} : { targetStepId: options.targetStepId }),
    ...(options.targetBranchKey === undefined ? {} : { targetBranchKey: options.targetBranchKey }),
  });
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
  return { status: "success", node: walked.node, branchNodes };
}

function resolveTargetBranchId(options: {
  readonly events: readonly Event[];
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
  readonly targetStepId?: string;
  readonly targetBranchKey?: string;
}): string | undefined {
  if (options.targetBranchKey !== undefined) {
    for (const record of options.branchRecords.values()) {
      if (record.branchKey === options.targetBranchKey) {
        return record.branchId;
      }
    }
  }
  if (options.targetStepId !== undefined) {
    for (let index = options.events.length - 1; index >= 0; index -= 1) {
      const event = options.events[index];
      if (event?.stepId !== options.targetStepId) {
        continue;
      }
      const branchId = readAttemptBranchId(event);
      if (branchId !== undefined) {
        return branchId;
      }
    }
  }
  return undefined;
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
        node = joined;
        continue;
      }

      const folded = await foldParallelBranch({ match, attempt, context });
      if (folded.status === "failure") {
        return folded;
      }
      pendingParallel = {
        node,
        container,
        branches: { [match.branchId]: folded.output },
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
  }

  return { status: "success", node };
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
