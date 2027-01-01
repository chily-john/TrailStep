import type { Event } from "../../../../contracts/events/events.types.js";
import type { RunContext } from "../../../../contracts/run-context/run-context.types.js";
import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { coerceScalarStrings } from "../../../authoring/shape/shape.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { readRunState, writeRunState } from "../../../run-store/artifacts/artifacts.js";
import {
  findLifecycleCycleStartIndex,
  findLifecycleTerminalEvent,
  selectCurrentLifecycleCycle,
} from "../../../run-store/events/events.js";
import type { CancellationMarker } from "../../cancellation/cancellation.js";
import type {
  ResumeWaitOptions,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import type { WaitingWait } from "../../continuation/run-continuation/wait/wait.js";
import type { ReplayToWaitingStepResult } from "../../resume/resume.js";

type InvocationTrackRetryOptions =
  | { readonly mode: "failed-only" }
  | { readonly mode: "branch"; readonly branchId: string }
  | { readonly mode: "wait-answered" };

export interface RunInvocationOptions<TInput extends PlainObject, TOutput extends PlainObject> {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly input?: TInput;
  readonly resume?: { readonly runDir: string };
  readonly retry?: {
    readonly runDir: string;
    readonly kind: "manual" | "automatic";
    readonly track?: InvocationTrackRetryOptions;
  };
  readonly continue?: { readonly runDir: string };
  readonly previousEvents: readonly Event[];
  readonly runId: string;
  /** Requested base run name, used only when a fallback `workflow.started` is emitted. */
  readonly runName?: string;
  readonly runDir: string;
  readonly emit: (event: Event) => Promise<void>;
  readonly runContext: RunContext;
  readonly projectCwd: string;
  readonly cwd: string;
}

export type RunInvocation =
  | {
      readonly status: "ready";
      readonly workflowInput: PlainObject;
      readonly startNode: ContinuationResult | undefined;
      readonly waitResume: ReplayToWaitingStepResult | undefined;
      readonly branchResumes: Readonly<Record<string, ResumeWaitOptions>>;
      readonly isResume: boolean;
      readonly isRetry: boolean;
      readonly isWaitContinue: boolean;
      readonly isTrackRetry: boolean;
      readonly isWaitContinueTrackResume: boolean;
      readonly resumeWaitBranchOutput: boolean;
      readonly retryBranchId?: string;
      readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
      readonly initialWorkflowContext?: WorkflowInvocationContext;
    }
  | { readonly status: "cancelled"; readonly cancellation: CancellationMarker }
  | { readonly status: "waiting"; readonly wait: WaitingWait }
  | {
      readonly status: "failure";
      readonly failure: import("../../../../contracts/failures/failures.js").Failure;
    };

export function readyInvocation(options: {
  readonly workflowInput: PlainObject;
  readonly startNode?: ContinuationResult;
  readonly waitResume?: ReplayToWaitingStepResult;
  readonly branchResumes?: Readonly<Record<string, ResumeWaitOptions>>;
  readonly isResume?: boolean;
  readonly isRetry?: boolean;
  readonly isWaitContinue?: boolean;
  readonly isTrackRetry?: boolean;
  readonly isWaitContinueTrackResume?: boolean;
  readonly resumeWaitBranchOutput?: boolean;
  readonly retryBranchId?: string;
  readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
  readonly initialWorkflowContext?: WorkflowInvocationContext;
}): RunInvocation {
  return {
    status: "ready",
    workflowInput: options.workflowInput,
    startNode: options.startNode,
    waitResume: options.waitResume,
    branchResumes: options.branchResumes ?? {},
    isResume: options.isResume ?? false,
    isRetry: options.isRetry ?? false,
    isWaitContinue: options.isWaitContinue ?? false,
    isTrackRetry: options.isTrackRetry ?? false,
    isWaitContinueTrackResume: options.isWaitContinueTrackResume ?? false,
    resumeWaitBranchOutput: options.resumeWaitBranchOutput ?? false,
    ...(options.retryBranchId === undefined ? {} : { retryBranchId: options.retryBranchId }),
    ...(options.initialInvocationFrames === undefined
      ? {}
      : { initialInvocationFrames: options.initialInvocationFrames }),
    ...(options.initialWorkflowContext === undefined
      ? {}
      : { initialWorkflowContext: options.initialWorkflowContext }),
  };
}

export async function replayWithoutClobberingStateOnFailure<T extends { readonly status: string }>(
  runDir: string,
  replay: () => Promise<T>,
): Promise<T> {
  const stateBeforeReplay = await readRunState(runDir);
  const result = await replay();
  if (result.status === "failure") {
    await writeRunState(runDir, stateBeforeReplay);
  }
  return result;
}

export function readPreviousTerminalWorkflowStatus(
  events: readonly Event[],
): "completed" | "failed" | "cancelled" | undefined {
  return findLifecycleTerminalEvent(events)?.state;
}

/**
 * Events belonging to the run's current lifecycle cycle. Terminal and
 * cancellation checks use this shared window so a resumed run is not judged by
 * an earlier cycle's events.
 */
function eventsSinceLastReopen(events: readonly Event[]): readonly Event[] {
  return selectCurrentLifecycleCycle(events);
}

/**
 * Terminal status of the run's current lifecycle cycle. A run that was
 * cancelled in an earlier cycle and re-opened since is judged by its current
 * cycle, not by the older cancellation.
 */
export function readCycleTerminalWorkflowStatus(
  events: readonly Event[],
): "completed" | "failed" | "cancelled" | undefined {
  return readPreviousTerminalWorkflowStatus(eventsSinceLastReopen(events));
}

/**
 * Index of the last step.cancelled event of the run's current cycle, or
 * undefined when the current cycle has no cancelled step to retry.
 */
export function findCycleCancelledStepIndex(events: readonly Event[]): number | undefined {
  const cycleStartIndex = findLifecycleCycleStartIndex(events);
  for (let index = events.length - 1; index >= cycleStartIndex; index -= 1) {
    const event = events[index];
    if (event?.type === "step.cancelled" && event.stepId !== undefined) {
      return index;
    }
  }

  return undefined;
}

export function readExistingCancellationEvent(
  events: readonly Event[],
): CancellationMarker | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "workflow.cancelled") {
      continue;
    }

    return cancellationFromPayload(event.payload);
  }

  return undefined;
}

function cancellationFromPayload(payload: Record<string, unknown>): CancellationMarker {
  return {
    ...(typeof payload.requestedAt === "string" ? { requestedAt: payload.requestedAt } : {}),
    ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
    ...(typeof payload.source === "string" ? { source: payload.source } : {}),
  };
}

/**
 * Validates caller-supplied workflow input against the workflow's input
 * shape, coercing stringified scalars first.
 *
 * An MCP client that stringifies nested input delivers values like
 * `{ maxTurns: "25" }`; the coercion turns those into the scalar type the
 * schema declares (when the conversion is unambiguous) so the run does not
 * fail input validation. The coerced value is what gets persisted with the
 * run, so a replayed or resumed run validates the same value.
 */
export function assertWorkflowInput<TInput extends PlainObject>(
  inputSchema: Schema<TInput> | undefined,
  input: unknown,
): TInput {
  if (!inputSchema) {
    return input as TInput;
  }

  const coerced = coerceScalarStrings(input, inputSchema.jsonSchema);

  return inputSchema.assert(coerced, "workflow input") as TInput;
}
