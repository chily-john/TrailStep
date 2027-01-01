import type { WorkflowStartedPayload } from "../../../../contracts/events/events.types.js";
import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { normalizeShape } from "../../../authoring/shape/shape.js";
import { createEvent } from "../../../run-store/events/events.js";
import {
  clearCancellationMarker,
  readCancellationMarker,
} from "../../cancellation/cancellation.js";
import {
  findDanglingInteractiveSessionStart,
  reattachInProgressStep,
  replayToFailedStep,
} from "../../resume/resume.js";
import { prepareContinue, prepareRetry } from "./continue-retry.js";
import {
  assertWorkflowInput,
  findCycleCancelledStepIndex,
  type RunInvocation,
  type RunInvocationOptions,
  readCycleTerminalWorkflowStatus,
  readExistingCancellationEvent,
  readPreviousTerminalWorkflowStatus,
  readyInvocation,
  replayWithoutClobberingStateOnFailure,
} from "./preparation.js";
import { createWorkflowStartedProvenance } from "./provenance.js";

/**
 * The resume/continue/retry/start decision.
 *
 * A continuation invocation consumes any pending cancellation marker and
 * skips the pre-dispatch cancellation check; a fresh invocation honours an
 * existing cancellation event or marker before emitting anything. Each flow
 * emits its own resumed/retryStarted/started event and returns the input and
 * start node the handoff will run.
 */
export async function prepareRunInvocation<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
): Promise<RunInvocation> {
  const inputSchema = options.workflow.inputShape
    ? normalizeShape(options.workflow.inputShape)
    : options.workflow.input;

  const isContinuationInvocation =
    options.resume !== undefined || options.continue !== undefined || options.retry !== undefined;
  if (isContinuationInvocation) {
    // An explicit resume/continue/retry consumes any pending cancellation so
    // a cancelled run is never permanently bricked: the run resumes from
    // where it stopped and the cycle's workflow.resumed event re-opens it.
    await clearCancellationMarker(options.runDir);
  }

  const previousTerminalStatus = readPreviousTerminalWorkflowStatus(options.previousEvents);
  // A retry of a run that was cancelled in its current cycle re-executes the
  // step the cancellation interrupted. The cycle view keeps a cancellation
  // from an earlier (already resumed) cycle from becoming the retry target.
  const isCancelledCycleRetry =
    options.retry !== undefined &&
    readCycleTerminalWorkflowStatus(options.previousEvents) === "cancelled";
  const cancelledRetryTarget = isCancelledCycleRetry
    ? findCycleCancelledStepIndex(options.previousEvents)
    : undefined;
  const existingCancellation = readExistingCancellationEvent(options.previousEvents);
  const cancellation = isContinuationInvocation
    ? undefined
    : previousTerminalStatus === undefined || previousTerminalStatus === "cancelled"
      ? (existingCancellation ?? (await readCancellationMarker(options.runDir)))
      : undefined;
  if (cancellation !== undefined) {
    return { status: "cancelled", cancellation };
  }

  if (options.resume !== undefined) {
    return prepareResume(options, inputSchema);
  }

  if (options.continue !== undefined) {
    return prepareContinue(options, inputSchema);
  }

  if (options.retry !== undefined) {
    return prepareRetry(options, inputSchema, isCancelledCycleRetry, cancelledRetryTarget);
  }

  return prepareStart(options, inputSchema);
}

async function prepareResume<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
  inputSchema: Schema<TInput> | undefined,
): Promise<RunInvocation> {
  const danglingAnchor = findDanglingInteractiveSessionStart(options.previousEvents);
  const replay = await replayWithoutClobberingStateOnFailure(options.runDir, () =>
    danglingAnchor
      ? reattachInProgressStep({
          workflow: options.workflow,
          events: options.previousEvents,
          runDir: options.runDir,
        })
      : replayToFailedStep({
          workflow: options.workflow,
          events: options.previousEvents,
          runDir: options.runDir,
        }),
  );
  if (replay.status === "failure") {
    return { status: "failure", failure: replay.failure };
  }
  await options.runContext.state.hydratePersisted();
  await options.runContext.globalState.hydratePersisted();

  const workflowInput = assertWorkflowInput(inputSchema, replay.input);
  await options.emit(
    createEvent({
      runId: options.runId,
      workflowId: options.workflow.id,
      type: "workflow.resumed",
      payload: {
        resumedFromRunDir: options.runDir,
        resumedStepId: replay.resumedStepId,
        sourceFailureEventId: replay.sourceFailureEventId,
      },
    }),
  );

  return readyInvocation({
    workflowInput,
    startNode: replay.node,
    isResume: true,
    initialInvocationFrames: replay.invocationFrames,
    initialWorkflowContext: replay.workflowContext,
  });
}

async function prepareStart<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
  inputSchema: Schema<TInput> | undefined,
): Promise<RunInvocation> {
  const workflowInput = assertWorkflowInput(inputSchema, options.input);
  // A freshly created run directory already carries its staged
  // `workflow.started` event as the creation publication marker; emit only
  // when a caller supplied an existing trail without one.
  const alreadyStarted = options.previousEvents.some((event) => event.type === "workflow.started");
  if (!alreadyStarted) {
    const provenance = createWorkflowStartedProvenance({
      projectCwd: options.projectCwd,
      cwd: options.cwd,
    });
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflow.id,
        type: "workflow.started",
        payload: {
          input: workflowInput,
          ...(options.runName === undefined ? {} : { runName: options.runName }),
          ...(provenance === undefined ? {} : { provenance }),
        } satisfies WorkflowStartedPayload,
      }),
    );
  }

  return readyInvocation({ workflowInput });
}

export { findAnsweredParallelBranches } from "./parallel-track.js";
export type {
  RunInvocation,
  RunInvocationOptions,
} from "./preparation.js";
export { createWorkflowStartedProvenance } from "./provenance.js";
