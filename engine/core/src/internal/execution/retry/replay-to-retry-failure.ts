import type { Event } from "../../../contracts/events/events.types.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../json/json.js";
import type { StepNode } from "../../authoring/step/step.js";
import type { Workflow } from "../../authoring/workflow/workflow.js";
import { selectLatestUnresolvedFailure } from "../../run-store/summaries/summaries.js";
import type {
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "../continuation/continuation.js";
import {
  nonIdempotentReplayRefusal,
  readAttemptBranchId,
  recordedBranchIdentityForAttempt,
  replayCompletedSteps,
} from "../resume/resume.js";

export async function replayToRetryFailure<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly runDir: string;
}): Promise<
  | {
      readonly status: "success";
      readonly input: PlainObject;
      readonly node: StepNode;
      readonly retriedStepId: string;
      readonly sourceFailureEventId: string;
      readonly sourceFailureReplayPosition: number;
      readonly branchId?: string;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const failure = selectLatestUnresolvedFailure(options.events);
  if (!failure) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_target_not_failed",
        "Retry target has no latest unresolved failure.",
      ),
    };
  }

  if (
    !isAcceptedRetryWorkflowId({
      workflowId: options.workflow.id,
      events: options.events,
      failureEvent: failure.event,
      failureWorkflowId: failure.workflowId,
    })
  ) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_workflow_mismatch",
        `Retry target workflow ${failure.workflowId} does not match ${options.workflow.id}.`,
      ),
    };
  }

  if (!failure.workflowInput) {
    return {
      status: "failure",
      failure: retryFailure("retry_target_not_found", "workflow.started payload is missing input."),
    };
  }

  if (!failure.stepId) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_target_not_failed",
        failure.event.type === "workflow.failed"
          ? "Workflow failure has no associated step ID. This run may use unsupported historical retry metadata."
          : "Failed retry target event has no step ID.",
      ),
    };
  }

  const targetIdentity = recordedBranchIdentityForAttempt({
    events: options.events,
    event: failure.event,
    eventIndex: failure.replayPosition,
  });
  const replay = await replayCompletedSteps({
    workflow: options.workflow,
    events: eventsBeforeRetryTarget(
      options.events,
      failure.replayPosition,
      failure.stepId,
      failure.event,
      targetIdentity.branchId,
    ),
    input: failure.workflowInput,
    targetStepId: failure.stepId,
    runDir: options.runDir,
    ...(targetIdentity.branchId === undefined ? {} : { targetBranchId: targetIdentity.branchId }),
    ...(targetIdentity.branchKey === undefined
      ? {}
      : { targetBranchKey: targetIdentity.branchKey }),
  });
  if (replay.status === "failure") {
    return replay;
  }

  const { node } = replay;
  // The retried step re-executes its do phase. When that phase is explicitly
  // non-idempotent and the trail already shows a failed attempt for the step,
  // retry must refuse instead of silently re-running the side effect. The
  // replay window above excludes the failure event itself, so the refusal
  // check consults the full trail.
  const nonIdempotentRefusal = nonIdempotentReplayRefusal({
    node,
    events: options.events,
    stepId: failure.stepId,
  });
  if (nonIdempotentRefusal) {
    return { status: "failure", failure: nonIdempotentRefusal };
  }

  if (node.onError) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_unsupported_history",
        `Retry does not support onError history for step ${node.config.id}.`,
      ),
    };
  }

  return {
    status: "success",
    input: failure.workflowInput,
    node,
    retriedStepId: failure.stepId,
    sourceFailureEventId: failure.sourceFailureEventId ?? failure.event.id,
    sourceFailureReplayPosition: failure.replayPosition,
    ...(targetIdentity.branchId === undefined ? {} : { branchId: targetIdentity.branchId }),
    invocationFrames: replay.invocationFrames,
    workflowContext: replay.workflowContext,
  };
}

function isAcceptedRetryWorkflowId(options: {
  readonly workflowId: string;
  readonly events: readonly Event[];
  readonly failureEvent: Event;
  readonly failureWorkflowId: string;
}): boolean {
  if (options.failureWorkflowId === options.workflowId) {
    return true;
  }
  return options.events.some(
    (event) =>
      event.id !== options.failureEvent.id && event.workflowId === options.failureWorkflowId,
  );
}

function eventsBeforeRetryTarget(
  events: readonly Event[],
  replayPosition: number,
  targetStepId: string,
  targetEvent: Event,
  targetBranchId: string | undefined,
): readonly Event[] {
  const eventsBeforeFailure = events.slice(0, replayPosition);
  const excludedPositions = new Set<number>();

  for (const event of eventsBeforeFailure) {
    if (event.type !== "workflow.retryStarted") {
      continue;
    }

    const resolvedPosition = readSourceFailureReplayPosition(event);
    if (resolvedPosition === undefined || resolvedPosition >= replayPosition) {
      continue;
    }

    for (const position of resolvedAttemptPositions(events, resolvedPosition)) {
      excludedPositions.add(position);
    }
  }

  if (targetEvent.type === "step.started") {
    return eventsBeforeFailure.filter(
      (event, index) => !excludedPositions.has(index) || shouldKeepResolvedAttemptEvent(event),
    );
  }

  let targetAttemptStartPosition = -1;
  let fallbackAttemptStartPosition = -1;
  for (let index = eventsBeforeFailure.length - 1; index >= 0; index -= 1) {
    const event = eventsBeforeFailure[index];
    if (excludedPositions.has(index)) {
      continue;
    }

    if (event?.type === "step.started" && event.stepId === targetStepId) {
      if (fallbackAttemptStartPosition === -1) {
        fallbackAttemptStartPosition = index;
      }
      const eventBranchId = readAttemptBranchId(event);
      if (
        targetBranchId === undefined ||
        eventBranchId === undefined ||
        eventBranchId === targetBranchId
      ) {
        targetAttemptStartPosition = index;
        break;
      }
    }
  }
  if (targetAttemptStartPosition === -1) {
    targetAttemptStartPosition = fallbackAttemptStartPosition;
  }

  return eventsBeforeFailure.filter((event, index) => {
    if (excludedPositions.has(index) && !shouldKeepResolvedAttemptEvent(event)) {
      return false;
    }

    const eventBranchId = readAttemptBranchId(event);
    const sameTargetBranch =
      targetBranchId === undefined ||
      eventBranchId === undefined ||
      eventBranchId === targetBranchId;
    return (
      targetAttemptStartPosition === -1 ||
      index <= targetAttemptStartPosition ||
      event.type !== "step.completed" ||
      event.stepId !== targetStepId ||
      !sameTargetBranch
    );
  });
}

function shouldKeepResolvedAttemptEvent(event: Event): boolean {
  // Replay must not consume completed outputs from a previously failed attempt,
  // but it still needs the attempt's start/terminal events so step artifact
  // ordinals remain aligned with the original event stream and failed starts are
  // paired off before later retried attempts with the same step id complete.
  return (
    event.type === "step.started" || event.type === "step.failed" || event.type === "step.cancelled"
  );
}

function readSourceFailureReplayPosition(event: Event): number | undefined {
  const { sourceFailureReplayPosition } = event.payload;
  return typeof sourceFailureReplayPosition === "number" ? sourceFailureReplayPosition : undefined;
}

function resolvedAttemptPositions(
  events: readonly Event[],
  resolvedPosition: number,
): readonly number[] {
  const resolvedEvent = events[resolvedPosition];
  if (!resolvedEvent?.stepId) {
    return [resolvedPosition];
  }

  const attemptStartPosition = findAttemptStartPosition(
    events,
    resolvedPosition,
    resolvedEvent.stepId,
    readAttemptBranchId(resolvedEvent),
  );
  const startPosition = attemptStartPosition === -1 ? resolvedPosition : attemptStartPosition;
  const positions: number[] = [];
  for (let position = startPosition; position <= resolvedPosition; position += 1) {
    positions.push(position);
  }

  return positions;
}

function findAttemptStartPosition(
  events: readonly Event[],
  resolvedPosition: number,
  stepId: string,
  branchId: string | undefined,
): number {
  let fallback = -1;
  for (let index = resolvedPosition; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "step.started" || event.stepId !== stepId) {
      continue;
    }
    if (fallback === -1) {
      fallback = index;
    }
    const eventBranchId = readAttemptBranchId(event);
    if (branchId === undefined || eventBranchId === undefined || eventBranchId === branchId) {
      return index;
    }
  }
  return fallback;
}

function retryFailure(code: string, message: string): Failure {
  return { code, message };
}
