import type {
  RetryPolicyInput,
  TimeoutPolicyInput,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../contracts/agents/agents.types.js";
import type { PlainObject } from "../../../../json/json.js";
import {
  resolveRetryPolicy,
  resolveStallPolicy,
  resolveTimeoutPolicy,
} from "../../../authoring/policies/policies.js";
import type { StepNode } from "../../../authoring/step/step.js";
import {
  firstPromptPhase,
  getStepPhases,
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isDoneNode,
  isFailNode,
  isParallelNode,
  isStepNode,
} from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import { createEvent } from "../../../run-store/events/events.js";
import { attemptBudget } from "../../../run-store/run-state/run-state.js";
import {
  cancellationPayload,
  isWorkflowCancellationError,
} from "../../cancellation/cancellation.js";
import { shouldRetryStepFailure, stepExecutionFailure } from "../../failures/failures.js";
import type {
  ResumeWaitOptions,
  RunContinuationOptions,
  StepPostContinuations,
} from "./step/step.js";
import {
  continuationFailure,
  errorMessage,
  exhaustedStepAttemptFailure,
  runStepAttempt,
  type StepAttemptOutcome,
  unsupportedContinuationFailure,
} from "./step/step.js";
import type { SplitPostContinuation } from "./workflow-invocation.js";

export type StepExecutionOutcome = StepAttemptOutcome;

export interface StepExecutionContext {
  readonly options: RunContinuationOptions;
  readonly stepNode: StepNode;
  readonly resumeWait: ResumeWaitOptions | undefined;
  readonly stepIndex: number;
  /** Durable scheduler branch executing this step, when running under the scheduler (A2b). */
  readonly branchId?: string;
  readonly currentWorkflowId: string;
  readonly currentWorkflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly currentWorkflowTimeout: TimeoutPolicyInput | undefined;
  readonly currentWorkflowRetry: RetryPolicyInput | undefined;
  readonly trailstepConfig: TrailStepConfig | undefined;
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
  const { options, stepNode } = context;
  const { config } = stepNode;
  const resumeWait = context.resumeWait;
  const currentWorkflowId = context.currentWorkflowId;
  const trailstepConfig = context.trailstepConfig;

  const phases = getStepPhases(stepNode);
  const hasPrompt = phases.some((phase) => phase.kind === "prompt");
  const timeoutPolicy = resolveTimeoutPolicy({
    global: trailstepConfig?.settings?.timeout,
    workflow:
      context.currentWorkflowTimeout ??
      trailstepConfig?.workflows?.[currentWorkflowId]?.settings?.timeout,
    step: config.timeout,
  });
  const stallPolicy = resolveStallPolicy({
    global: trailstepConfig?.settings?.stallTimeout,
    workflow: trailstepConfig?.workflows?.[currentWorkflowId]?.settings?.stallTimeout,
    step: config.stallTimeout,
  });
  const maxSubPrompts =
    firstPromptPhase(phases)?.maxSubPrompts ??
    config.maxSubPrompts ??
    trailstepConfig?.workflows?.[currentWorkflowId]?.settings?.maxSubPrompts;
  const retryPolicy = resolveRetryPolicy({
    global: trailstepConfig?.settings?.retry,
    workflow:
      context.currentWorkflowRetry ??
      trailstepConfig?.workflows?.[currentWorkflowId]?.settings?.retry,
    step: config.retry,
  });
  // Automatic retry is skipped when the step's do phase is explicitly
  // non-idempotent (re-executing it must never happen silently) or when the
  // author supplied an explicit error continuation (they took over failure
  // handling).
  const doPhaseAllowsAutomaticRetry = !phases.some(
    (phase) => phase.kind === "do" && phase.idempotent === false,
  );
  const attemptBranchId = options.branchId ?? "root";
  const budgetBefore =
    options.getRunState === undefined
      ? undefined
      : attemptBudget(options.getRunState(), {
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

  if (resumeWait === undefined && recordedFailures >= retryPolicy.maxAttempts) {
    const failure = exhaustedStepAttemptFailure({
      stepId: config.id,
      attemptFailures: recordedFailures,
      maxAttempts: retryPolicy.maxAttempts,
      ...(budgetBefore?.lastFailure === undefined
        ? {}
        : { recordedFailure: budgetBefore.lastFailure }),
    });
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: currentWorkflowId,
        stepId: config.id,
        type: "step.failed",
        payload: { failure },
      }),
    );
    return { kind: "result", result: { status: "failure", failure } };
  }

  if (resumeWait === undefined) {
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: currentWorkflowId,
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
  }

  const budgetAtEntry =
    options.getRunState === undefined
      ? undefined
      : attemptBudget(options.getRunState(), {
          branchId: attemptBranchId,
          stepId: config.id,
        });
  const initialAttempt = budgetAtEntry?.nextAttempt ?? recordedFailures + 1;

  let attempt = initialAttempt;
  for (;;) {
    if (options.getRunState !== undefined) {
      const liveBudget = attemptBudget(options.getRunState(), {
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
        options,
        stepNode,
        resumeWait,
        stepIndex: context.stepIndex,
        ...(context.branchId === undefined ? {} : { branchId: context.branchId }),
        currentWorkflowId,
        currentWorkflowAgents: context.currentWorkflowAgents,
        trailstepConfig,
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
      if (isWorkflowCancellationError(error)) {
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: currentWorkflowId,
            stepId: config.id,
            type: "step.cancelled",
            payload: cancellationPayload(error.cancellation),
          }),
        );
        return {
          kind: "result",
          result: { status: "cancelled", cancellation: error.cancellation },
        };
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
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: currentWorkflowId,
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
        continue;
      }

      await options.emit(
        createEvent({
          runId: options.runId,
          workflowId: currentWorkflowId,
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
        if (Array.isArray(nextNode) && options.returnContinuationArrays === true) {
          return {
            kind: "result",
            result: {
              status: "split",
              nodes: nextNode,
              source: errorSource,
              ...context.splitPostContinuations(undefined),
            },
          };
        }

        if (isParallelNode(nextNode) && options.returnContinuationArrays === true) {
          return {
            kind: "result",
            result: {
              status: "split",
              nodes: nextNode.nodes,
              source: errorSource,
              ...context.splitPostContinuations(nextNode.postContinuation),
            },
          };
        }

        if (options.returnContinuationArrays === true && isAbsoluteDoneNode(nextNode)) {
          return {
            kind: "result",
            result: {
              status: "absoluteSuccess",
              output: nextNode.output,
              ...(nextNode.message === undefined ? {} : { message: nextNode.message }),
            },
          };
        }

        if (options.returnContinuationArrays === true && isAbsoluteFailNode(nextNode)) {
          return {
            kind: "result",
            result: {
              status: "absoluteFailure",
              failure: nextNode.failure,
              ...(nextNode.message === undefined ? {} : { message: nextNode.message }),
            },
          };
        }

        const unsupportedErrorFailure = unsupportedContinuationFailure(nextNode, errorSource);
        if (unsupportedErrorFailure !== undefined) {
          return {
            kind: "result",
            result: { status: "failure", failure: unsupportedErrorFailure },
          };
        }

        if (
          !isStepNode(nextNode) &&
          !isWorkflowInvocationNode(nextNode) &&
          !isDoneNode(nextNode) &&
          !isFailNode(nextNode)
        ) {
          return {
            kind: "result",
            result: { status: "failure", failure: continuationFailure(errorSource) },
          };
        }

        return { kind: "next", node: nextNode, source: errorSource };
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
