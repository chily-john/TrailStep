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
  recordedBranchIdentityForAttempt,
  replayCompletedSteps,
} from "../replay-completed-steps/replay-completed-steps.js";

export async function replayToFailedStep<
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
      readonly resumedStepId: string;
      readonly sourceFailureEventId: string;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const startedEvent = options.events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_found",
        "Resume target has no workflow.started event.",
      ),
    };
  }

  if (startedEvent.workflowId !== options.workflow.id) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_workflow_mismatch",
        `Resume target workflow ${startedEvent.workflowId} does not match ${options.workflow.id}.`,
      ),
    };
  }

  const terminalEvent = options.events.at(-1);
  if (terminalEvent?.type !== "workflow.failed") {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_failed",
        "Resume target must end in workflow.failed.",
      ),
    };
  }

  const recoveredFailedStep = options.events.find(
    (event, index) =>
      event.type === "step.failed" &&
      options.events
        .slice(index + 1)
        .some(
          (laterEvent) =>
            laterEvent.type === "step.completed" && laterEvent.stepId === event.stepId,
        ),
  );
  if (recoveredFailedStep) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_unsupported_history",
        `Resume does not support recovered onError history for step ${recoveredFailedStep.stepId ?? "<missing>"}.`,
      ),
    };
  }

  const failedStepEvents = options.events.filter((event) => event.type === "step.failed");
  if (failedStepEvents.length !== 1) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_multiple_failed_steps",
        "Resume target must contain exactly one failed step.",
      ),
    };
  }

  const failedStepEvent = failedStepEvents[0];
  if (!failedStepEvent) {
    return {
      status: "failure",
      failure: resumeFailure("resume_target_not_failed", "Resume target has no failed step."),
    };
  }

  if (!failedStepEvent.stepId) {
    return {
      status: "failure",
      failure: resumeFailure("resume_target_not_failed", "Failed step event has no step id."),
    };
  }

  const input = readPlainPayload(startedEvent, "input");
  if (!input) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_found",
        "workflow.started payload is missing input.",
      ),
    };
  }

  const failedStepEventIndex = options.events.indexOf(failedStepEvent);
  const targetIdentity = recordedBranchIdentityForAttempt({
    events: options.events,
    event: failedStepEvent,
    eventIndex: failedStepEventIndex,
  });
  const replay = await replayCompletedSteps({
    workflow: options.workflow,
    events: options.events,
    input,
    targetStepId: failedStepEvent.stepId,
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
  if (node.onError) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_unsupported_history",
        `Resume does not support onError history for step ${node.config.id}.`,
      ),
    };
  }

  return {
    status: "success",
    input,
    node,
    resumedStepId: failedStepEvent.stepId,
    sourceFailureEventId: failedStepEvent.id,
    invocationFrames: replay.invocationFrames,
    workflowContext: replay.workflowContext,
  };
}

function resumeFailure(code: string, message: string): Failure {
  return { code, message };
}
