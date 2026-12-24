import type { RunRuntimeOptions } from "../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../json/json.js";
import {
  resolveRetryPolicy,
  resolveStallPolicy,
  resolveTimeoutPolicy,
} from "../../../authoring/policies/policies.js";
import type { StepNode } from "../../../authoring/step/step.js";
import { firstPromptPhase, getStepPhases } from "../../../authoring/step/step.js";
import { createEvent } from "../../../run-store/events/events.js";
import { attemptBudget } from "../../../run-store/run-state/run-state.js";
import {
  abortedSignalMarker,
  type CancellationMarker,
  cancellationPayload,
  isWorkflowCancellationError,
} from "../../cancellation/cancellation.js";
import { shouldRetryStepFailure, stepExecutionFailure } from "../../failures/failures.js";
import type { ResumeWaitOptions, StepPostContinuations } from "./step/step.js";
import {
  errorMessage,
  exhaustedStepAttemptFailure,
  runStepAttempt,
  type StepAttemptOutcome,
  shapeContinuationNode,
} from "./step/step.js";
import type { SplitPostContinuation } from "./workflow-invocation.js";

export type StepExecutionOutcome = StepAttemptOutcome;

export interface StepExecutionContext {
  readonly runtime: RunRuntimeOptions;
  readonly stepNode: StepNode;
  readonly resumeWait: ResumeWaitOptions | undefined;
  readonly stepIndex: number;
  /** Durable scheduler branch executing this step, when running under the scheduler (A2b). */
  readonly branchId?: string;
  readonly workflowId: string;
  /** Internal scheduler execution signal for cancellation-aware steps. */
  readonly executionSignal?: AbortSignal;
  /** Whether array/parallel node returns shape into a scheduler split result. */
  readonly returnContinuationArrays?: boolean;
  readonly splitPostContinuations: (
    postContinuation: SplitPostContinuation | undefined,
  ) => StepPostContinuations;
}

/**
 * Runs a step node end to end: resolves the step's timeout/retry policies,
 * emits the step lifecycle events, and drives the attempt loop (including
 * automatic retries and the author's error continuation).
 */
export async function runStepExecution(
  context: StepExecutionContext,
): Promise<StepExecutionOutcome> {
  const { runtime, stepNode } = context;
  const { config } = stepNode;
  const resumeWait = context.resumeWait;
  const workflowId = context.workflowId;
  const trailstepConfig = runtime.trailstepConfig;

  const phases = getStepPhases(stepNode);
  const hasPrompt = phases.some((phase) => phase.kind === "prompt");
  const timeoutPolicy = resolveTimeoutPolicy({
    global: trailstepConfig?.settings?.timeout,
    workflow:
      runtime.workflowTimeout ?? trailstepConfig?.workflows?.[workflowId]?.settings?.timeout,
    step: config.timeout,
  });
  const stallPolicy = resolveStallPolicy({
    global: trailstepConfig?.settings?.stallTimeout,
    workflow: trailstepConfig?.workflows?.[workflowId]?.settings?.stallTimeout,
    step: config.stallTimeout,
  });
  const maxSubPrompts =
    firstPromptPhase(phases)?.maxSubPrompts ??
    config.maxSubPrompts ??
    trailstepConfig?.workflows?.[workflowId]?.settings?.maxSubPrompts;
  const retryPolicy = resolveRetryPolicy({
    global: trailstepConfig?.settings?.retry,
    workflow: runtime.workflowRetry ?? trailstepConfig?.workflows?.[workflowId]?.settings?.retry,
    step: config.retry,
  });
  // Automatic retry is skipped when the step's do phase is explicitly
  // non-idempotent (re-executing it must never happen silently) or when the
  // author supplied an explicit error continuation (they took over failure
  // handling).
  const doPhaseAllowsAutomaticRetry = !phases.some(
    (phase) => phase.kind === "do" && phase.idempotent === false,
  );
  const attemptBranchId = context.branchId ?? "root";
  const budgetBefore =
    runtime.getRunState === undefined
      ? undefined
      : attemptBudget(runtime.getRunState(), {
          branchId: attemptBranchId,
          stepId: config.id,
        });
  const recordedFailures = budgetBefore?.failures ?? 0;
  // Satisfied wait outputs stay shared across retry attempts of this step so
  // a retried attempt records each wait satisfied exactly once.
  const attemptWaitOutputs = Object.create(null) as Record<string, PlainObject>;
  for (const [waitId, output] of Object.entries(resumeWait?.waitOutputs ?? {})) {
    attemptWaitOutputs[waitId] = output;
  }

  // A resumed wait step already emitted step.started in its original process,
  // so it counts as started for paired step.cancelled emission visibility.
  let stepStartedEmitted = resumeWait !== undefined;
  const cancellationOutcome = async (
    cancellation: CancellationMarker,
  ): Promise<StepExecutionOutcome> => {
    if (stepStartedEmitted) {
      await runtime.emit(
        createEvent({
          runId: runtime.runId,
          workflowId,
          stepId: config.id,
          type: "step.cancelled",
          payload: cancellationPayload(cancellation),
        }),
      );
      stepStartedEmitted = false;
    }
    return { kind: "result", result: { status: "cancelled", cancellation } };
  };

  const initialAbortedMarker = abortedSignalMarker(context.executionSignal);
  if (initialAbortedMarker !== undefined) {
    return await cancellationOutcome(initialAbortedMarker);
  }

  if (resumeWait === undefined && recordedFailures >= retryPolicy.maxAttempts) {
    const failure = exhaustedStepAttemptFailure({
      stepId: config.id,
      attemptFailures: recordedFailures,
      maxAttempts: retryPolicy.maxAttempts,
      ...(budgetBefore?.lastFailure === undefined
        ? {}
        : { recordedFailure: budgetBefore.lastFailure }),
    });
    await runtime.emit(
      createEvent({
        runId: runtime.runId,
        workflowId,
        stepId: config.id,
        type: "step.failed",
        payload: { failure },
      }),
    );
    return { kind: "result", result: { status: "failure", failure } };
  }

  if (resumeWait === undefined) {
    await runtime.emit(
      createEvent({
        runId: runtime.runId,
        workflowId,
        stepId: config.id,
        type: "step.started",
        payload: {
          stepName: config.id,
          ...(config.title === undefined ? {} : { title: config.title }),
          ...(config.description === undefined ? {} : { description: config.description }),
          kind: hasPrompt ? "agent" : "code",
        },
      }),
    );
    stepStartedEmitted = true;
  }

  const budgetAtEntry =
    runtime.getRunState === undefined
      ? undefined
      : attemptBudget(runtime.getRunState(), {
          branchId: attemptBranchId,
          stepId: config.id,
        });
  const initialAttempt = budgetAtEntry?.nextAttempt ?? recordedFailures + 1;

  let attempt = initialAttempt;
  for (;;) {
    const iterationAbortedMarker = abortedSignalMarker(context.executionSignal);
    if (iterationAbortedMarker !== undefined) {
      return await cancellationOutcome(iterationAbortedMarker);
    }
    if (runtime.getRunState !== undefined) {
      const liveBudget = attemptBudget(runtime.getRunState(), {
        branchId: attemptBranchId,
        stepId: config.id,
      });
      if (liveBudget.nextAttempt !== attempt) {
        throw new Error(
          `Step ${config.id} attempt accounting diverged: folded nextAttempt ${liveBudget.nextAttempt} != in-process attempt ${attempt}.`,
        );
      }
    }
    try {
      return await runStepAttempt({
        runtime,
        stepNode,
        resumeWait,
        stepIndex: context.stepIndex,
        ...(context.branchId === undefined ? {} : { branchId: context.branchId }),
        workflowId,
        ...(context.returnContinuationArrays === undefined
          ? {}
          : { returnContinuationArrays: context.returnContinuationArrays }),
        ...(context.executionSignal === undefined
          ? {}
          : { executionSignal: context.executionSignal }),
        timeoutPolicy,
        stallPolicy,
        maxSubPrompts,
        hasPrompt,
        attempt,
        initialAttempt,
        attemptWaitOutputs,
        splitPostContinuations: context.splitPostContinuations,
      });
    } catch (error) {
      // Execution-signal cancellation wins over provider AbortError/exit-code
      // failures; otherwise a cancellation marker error carries its own marker.
      const cancellation =
        abortedSignalMarker(context.executionSignal) ??
        (isWorkflowCancellationError(error) ? error.cancellation : undefined);
      if (cancellation !== undefined) {
        return await cancellationOutcome(cancellation);
      }

      const failure = stepExecutionFailure(error);
      // Automatic retry applies ONLY to retryable failures (transient by
      // default). A permanent failure fails the step on the first attempt and
      // produces the exact same event trail as before automatic retry existed.
      const failureIsRetryable = shouldRetryStepFailure(failure, retryPolicy.retryOn);

      if (
        doPhaseAllowsAutomaticRetry &&
        !stepNode.onError &&
        failureIsRetryable &&
        attempt < retryPolicy.maxAttempts
      ) {
        const failedAttempt = attempt;
        attempt += 1;
        await runtime.emit(
          createEvent({
            runId: runtime.runId,
            workflowId,
            stepId: config.id,
            type: "step.attemptFailed",
            payload: {
              attempt: failedAttempt,
              failure,
              maxAttempts: retryPolicy.maxAttempts,
              // How many provider dispatches this step has caused in total, so an operator can
              // see retry amplification instead of inferring it from a pile of agent.* events.
              // `attempt` is already absolute (persisted failures + this process's attempts), so
              // it is the cumulative dispatch count for the step.
              agentDispatches: failedAttempt,
            },
          }),
        );
        const retryAbortedMarker = abortedSignalMarker(context.executionSignal);
        if (retryAbortedMarker !== undefined) {
          return await cancellationOutcome(retryAbortedMarker);
        }
        continue;
      }

      await runtime.emit(
        createEvent({
          runId: runtime.runId,
          workflowId,
          stepId: config.id,
          type: "step.failed",
          payload: { failure },
        }),
      );

      if (!stepNode.onError) {
        return { kind: "result", result: { status: "failure", failure } };
      }

      try {
        const nextNode = stepNode.onError(failure);
        const errorSource = `error continuation for step ${config.id}`;
        const shaped = shapeContinuationNode(nextNode, {
          source: errorSource,
          ...(context.returnContinuationArrays === undefined
            ? {}
            : { returnContinuationArrays: context.returnContinuationArrays }),
          splitPostContinuations: context.splitPostContinuations,
        });
        if (shaped.kind === "result") {
          return { kind: "result", result: shaped.result };
        }
        return { kind: "next", node: shaped.node, source: shaped.source };
      } catch (errorContinuationError) {
        return {
          kind: "result",
          result: {
            status: "failure",
            failure: stepExecutionFailure(
              new Error(
                `error continuation for step ${config.id} failed: ${errorMessage(errorContinuationError)}`,
              ),
            ),
          },
        };
      }
    }
  }
}
