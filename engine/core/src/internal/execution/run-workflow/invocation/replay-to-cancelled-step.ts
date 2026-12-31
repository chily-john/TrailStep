import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { StepNode } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { readPlainPayload } from "../../../run-store/events/events.js";
import type {
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import {
  nonIdempotentReplayRefusal,
  readAttemptBranchId,
  recordedBranchIdentityForAttempt,
  replayCompletedSteps,
} from "../../resume/resume.js";

/**
 * Replay target for retrying a cancelled run.
 *
 * A cancelled run has no unresolved failure, so the ordinary retry path
 * (replayToRetryFailure) has nothing to target. The retry target of a
 * cancelled run is the step the cancellation interrupted: the run re-executes
 * that step instead of staying bricked.
 */
export async function replayToCancelledStep<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly runDir: string;
  readonly cancelledEventIndex: number;
}): Promise<
  | {
      readonly status: "success";
      readonly input: PlainObject;
      readonly node: StepNode;
      readonly retriedStepId: string;
      readonly sourceCancellationEventId: string;
      readonly branchId?: string;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const startedEvent = options.events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_target_not_found",
        "Retry target has no workflow.started event.",
      ),
    };
  }

  if (startedEvent.workflowId !== options.workflow.id) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_workflow_mismatch",
        `Retry target workflow ${startedEvent.workflowId} does not match ${options.workflow.id}.`,
      ),
    };
  }

  const input = readPlainPayload(startedEvent, "input");
  if (!input) {
    return {
      status: "failure",
      failure: retryFailure("retry_target_not_found", "workflow.started payload is missing input."),
    };
  }

  const cancelledEvent = options.events[options.cancelledEventIndex];
  const cancelledStepId = cancelledEvent?.stepId;
  if (
    cancelledEvent?.type !== "step.cancelled" ||
    cancelledStepId === undefined ||
    cancelledStepId === ""
  ) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_target_not_cancelled",
        "Cancelled run has no cancelled step to retry.",
      ),
    };
  }

  const targetIdentity = recordedBranchIdentityForAttempt({
    events: options.events,
    event: cancelledEvent,
    eventIndex: options.cancelledEventIndex,
  });
  // The cancelled attempt is the last step.started for that step before the
  // cancellation on the cancelled attempt's own branch. Duplicate step ids
  // across parallel branches must not move the retry target to another
  // branch's attempt; an undecorated legacy started event stays compatible.
  let attemptStartIndex = -1;
  let fallbackAttemptStartIndex = -1;
  for (let index = options.cancelledEventIndex; index >= 0; index -= 1) {
    const event = options.events[index];
    if (event?.type !== "step.started" || event.stepId !== cancelledStepId) {
      continue;
    }
    if (fallbackAttemptStartIndex === -1) {
      fallbackAttemptStartIndex = index;
    }
    const eventBranchId = readAttemptBranchId(event);
    if (
      targetIdentity.branchId === undefined ||
      eventBranchId === undefined ||
      eventBranchId === targetIdentity.branchId
    ) {
      attemptStartIndex = index;
      break;
    }
  }
  if (attemptStartIndex === -1) {
    attemptStartIndex = fallbackAttemptStartIndex;
  }
  if (attemptStartIndex === -1) {
    return {
      status: "failure",
      failure: retryFailure(
        "retry_target_not_cancelled",
        `Cancelled step ${cancelledStepId} has no recorded attempt to retry.`,
      ),
    };
  }
  const replay = await replayCompletedSteps({
    workflow: options.workflow,
    events: options.events.slice(0, attemptStartIndex),
    input,
    targetStepId: cancelledStepId,
    runDir: options.runDir,
    ...(targetIdentity.branchId === undefined ? {} : { targetBranchId: targetIdentity.branchId }),
    ...(targetIdentity.branchKey === undefined
      ? {}
      : { targetBranchKey: targetIdentity.branchKey }),
  });
  if (replay.status === "failure") {
    return replay;
  }

  // The cancelled attempt is being re-executed from its start. When its do
  // phase is explicitly non-idempotent and the cancelled attempt is in the
  // trail, retry must refuse instead of silently running the side effect again.
  const nonIdempotentRefusal = nonIdempotentReplayRefusal({
    node: replay.node,
    events: options.events.slice(attemptStartIndex, options.cancelledEventIndex + 1),
    stepId: cancelledStepId,
  });
  if (nonIdempotentRefusal) {
    return { status: "failure", failure: nonIdempotentRefusal };
  }

  return {
    status: "success",
    input,
    node: replay.node,
    retriedStepId: cancelledStepId,
    sourceCancellationEventId: cancelledEvent.id,
    ...(targetIdentity.branchId === undefined ? {} : { branchId: targetIdentity.branchId }),
    invocationFrames: replay.invocationFrames,
    workflowContext: replay.workflowContext,
  };
}

function retryFailure(code: string, message: string): Failure {
  return { code, message };
}
