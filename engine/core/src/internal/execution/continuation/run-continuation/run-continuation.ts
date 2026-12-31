import type { RunRuntimeOptions } from "../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { normalizeShape } from "../../../authoring/shape/shape.js";
import type { ContinuationResult, StepNode } from "../../../authoring/step/step.js";
import { isDoneNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import { abortedSignalMarker, readCancellationMarker } from "../../cancellation/cancellation.js";
import { stepExecutionFailure } from "../../failures/failures.js";
import { runStepExecution } from "./run-step-execution.js";
import type {
  RunContinuationOptions,
  RunContinuationResult,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "./step/step.js";
import {
  continuationFailure,
  errorMessage,
  failureFromError,
  shapeContinuationNode,
} from "./step/step.js";
import {
  frameInvocationContext,
  invocationContextForWorkflow,
  splitPostContinuations,
  splitPostStagesForContinuation,
} from "./workflow-invocation.js";

export type {
  ContinuationPostHandler,
  ResumeWaitOptions,
  RunContinuationOptions,
  RunContinuationResult,
  StepPostContinuations,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "./step/step.js";
export {
  errorMessage,
  failureFromError,
  type StepPhaseDoAction,
  type StepPhasePromptAction,
  type StepPhaseWaitAction,
  type StepPhaseWalkOptions,
  type StepPhaseWalkResult,
  walkStepPhases,
  withWaitsDoContext,
} from "./step/step.js";
export type { WaitingWait } from "./wait/wait.js";
export {
  claimWaitId,
  waitPhaseMatchesId,
} from "./wait/wait.js";
export {
  frameInvocationContext,
  invocationContextForWorkflow,
  rootInvocationContextForWorkflow,
  type SplitPostStage,
  splitPostContinuations,
  splitPostStagesForContinuation,
} from "./workflow-invocation.js";

/**
 * The single forwarding rule for the internal runtime-options carrier.
 *
 * Every boundary rebuilds its option bag with `...forwardRuntimeOptions(source)`
 * and overrides only the field(s) that boundary owns (a decorated emit, or the
 * current workflow's policy tier). Because the return type lists every carrier
 * key as required, adding a carrier field breaks this function first, and every
 * boundary receives it automatically instead of naming options by hand.
 */
export function forwardRuntimeOptions(runtime: RunRuntimeOptions): RunRuntimeOptions {
  return {
    runId: runtime.runId,
    emit: runtime.emit,
    getRunState: runtime.getRunState,
    maxSteps: runtime.maxSteps,
    workflowAgents: runtime.workflowAgents,
    workflowTimeout: runtime.workflowTimeout,
    workflowRetry: runtime.workflowRetry,
    runDir: runtime.runDir,
    tmpDir: runtime.tmpDir,
    projectCwd: runtime.projectCwd,
    cwd: runtime.cwd,
    trailstepConfig: runtime.trailstepConfig,
    env: runtime.env,
    workingAgentProcessRunner: runtime.workingAgentProcessRunner,
    providerWorkingRunner: runtime.providerWorkingRunner,
    providerStderrMode: runtime.providerStderrMode,
    processRunner: runtime.processRunner,
    interactiveAttached: runtime.interactiveAttached,
  };
}

export async function runContinuation(
  options: RunContinuationOptions,
): Promise<RunContinuationResult> {
  const runtime = forwardRuntimeOptions(options);
  let node: ContinuationResult = options.node;
  let source = options.initialSource;
  // A resumed run's newly-dispatched steps must continue the on-disk step
  // index sequence from where the original run left off (every step.started
  // ever recorded, successful or failed), not restart at 1 -- otherwise their
  // artifact directories collide with/shadow the pre-resume steps' dirs.
  let executedSteps = options.initialExecutedSteps ?? 0;
  let pendingResumeWait = options.resumeWait;
  const invocationFrames: WorkflowInvocationFrame[] = [...(options.initialInvocationFrames ?? [])];
  const initialContext = options.initialWorkflowContext;
  let currentWorkflowId = initialContext?.workflowId ?? options.workflowId;
  let currentWorkflowAgents = initialContext?.workflowAgents ?? runtime.workflowAgents;
  let currentWorkflowTimeout = initialContext?.workflowTimeout ?? runtime.workflowTimeout;
  let currentWorkflowRetry = initialContext?.workflowRetry ?? runtime.workflowRetry;
  let currentWorkflowOutputSchema = initialContext?.workflowOutputSchema;
  const currentWorkflowContext = (): WorkflowInvocationContext => ({
    workflowId: currentWorkflowId,
    workflowAgents: currentWorkflowAgents,
    ...(currentWorkflowTimeout === undefined ? {} : { workflowTimeout: currentWorkflowTimeout }),
    ...(currentWorkflowRetry === undefined ? {} : { workflowRetry: currentWorkflowRetry }),
    ...(currentWorkflowOutputSchema === undefined
      ? {}
      : { workflowOutputSchema: currentWorkflowOutputSchema }),
  });

  const splitPostContinuationsForCurrentFrames = (
    postContinuation:
      | ((output: PlainObject) => ContinuationResult | Promise<ContinuationResult>)
      | undefined,
  ) =>
    splitPostContinuations(
      splitPostStagesForContinuation({
        postContinuation,
        context: currentWorkflowContext(),
        frames: invocationFrames,
        currentWorkflowOutputSchema,
        currentWorkflowId,
      }),
    );

  runLoop: while (true) {
    const abortedMarker = abortedSignalMarker(options.executionSignal);
    if (abortedMarker !== undefined) {
      return { status: "cancelled", cancellation: abortedMarker };
    }
    const pendingCancellation = await readCancellationMarker(runtime.runDir);
    if (pendingCancellation !== undefined) {
      return { status: "cancelled", cancellation: pendingCancellation };
    }
    const postReadMarker = abortedSignalMarker(options.executionSignal);
    if (postReadMarker !== undefined) {
      return { status: "cancelled", cancellation: postReadMarker };
    }

    if (isDoneNode(node)) {
      let output = node.output;
      const doneMessage = node.message;
      while (invocationFrames.length > 0) {
        const frame = invocationFrames.pop();
        if (frame === undefined) {
          break;
        }
        const invocationWorkflowId = frame.invocationWorkflowId;
        try {
          output =
            currentWorkflowOutputSchema === undefined
              ? output
              : currentWorkflowOutputSchema.assert(
                  output,
                  `invoked workflow ${invocationWorkflowId} output`,
                );
        } catch (error) {
          return { status: "failure", failure: failureFromError(error) };
        }

        const callerContext = frameInvocationContext(frame);
        currentWorkflowId = callerContext.workflowId;
        currentWorkflowAgents = callerContext.workflowAgents;
        currentWorkflowTimeout = callerContext.workflowTimeout;
        currentWorkflowRetry = callerContext.workflowRetry;
        currentWorkflowOutputSchema = callerContext.workflowOutputSchema;

        if (frame.postContinuation !== undefined) {
          try {
            node = await frame.postContinuation(output);
          } catch (error) {
            return {
              status: "failure",
              failure: stepExecutionFailure(
                new Error(
                  `workflow invocation post failed for ${invocationWorkflowId}: ${errorMessage(error)}`,
                ),
              ),
            };
          }
          source = `post for workflow invocation ${invocationWorkflowId}`;
          continue runLoop;
        }
      }

      return {
        status: "success",
        output,
        ...(doneMessage === undefined ? {} : { message: doneMessage }),
      };
    }

    if (isWorkflowInvocationNode(node)) {
      const invocation = node;
      const inputSchema = invocation.workflow.inputShape
        ? normalizeShape(invocation.workflow.inputShape)
        : invocation.workflow.input;
      let input: PlainObject;
      try {
        input =
          inputSchema === undefined
            ? invocation.input
            : inputSchema.assert(
                invocation.input,
                `invoked workflow ${invocation.workflow.id} input`,
              );
      } catch (error) {
        return { status: "failure", failure: failureFromError(error) };
      }

      invocationFrames.push({
        workflowId: currentWorkflowId,
        workflowAgents: currentWorkflowAgents,
        ...(currentWorkflowTimeout === undefined
          ? {}
          : { workflowTimeout: currentWorkflowTimeout }),
        ...(currentWorkflowRetry === undefined ? {} : { workflowRetry: currentWorkflowRetry }),
        ...(currentWorkflowOutputSchema === undefined
          ? {}
          : { workflowOutputSchema: currentWorkflowOutputSchema }),
        invocationWorkflowId: invocation.workflow.id,
        ...(invocation.postContinuation === undefined
          ? {}
          : { postContinuation: invocation.postContinuation }),
      });
      const calleeContext = invocationContextForWorkflow(invocation.workflow);
      currentWorkflowId = calleeContext.workflowId;
      currentWorkflowAgents = calleeContext.workflowAgents;
      currentWorkflowTimeout = calleeContext.workflowTimeout;
      currentWorkflowRetry = calleeContext.workflowRetry;
      currentWorkflowOutputSchema = calleeContext.workflowOutputSchema;
      node = invocation.workflow.start(input);
      source = `workflow.start for workflow ${invocation.workflow.id}`;
      continue;
    }

    const shaped = shapeContinuationNode(node, {
      source,
      ...(options.returnContinuationArrays === undefined
        ? {}
        : { returnContinuationArrays: options.returnContinuationArrays }),
      ...(options.executionSignal === undefined
        ? {}
        : { executionSignal: options.executionSignal }),
      splitPostContinuations: splitPostContinuationsForCurrentFrames,
    });
    if (shaped.kind === "result") {
      return shaped.result.status === "split"
        ? { ...shaped.result, workflowContext: currentWorkflowContext() }
        : shaped.result;
    }
    source = shaped.source;

    // `shapeContinuationNode` returns `next` only for done, step, or workflow
    // invocation nodes; done and invocation were handled above, so this is the
    // step case.
    const stepNode = shaped.node as StepNode;
    const { config } = stepNode;
    const resumeWait = pendingResumeWait;
    if (resumeWait !== undefined && resumeWait.stepId !== config.id) {
      return {
        status: "failure",
        failure: continuationFailure(`wait resume for step ${resumeWait.stepId}`),
      };
    }

    const preStepMarker = abortedSignalMarker(options.executionSignal);
    if (preStepMarker !== undefined) {
      return { status: "cancelled", cancellation: preStepMarker };
    }

    let stepIndex: number;
    if (resumeWait === undefined) {
      if (executedSteps >= runtime.maxSteps) {
        return {
          status: "failure",
          failure: stepExecutionFailure(
            new Error(`workflow exceeded maxSteps guard (${runtime.maxSteps})`),
          ),
        };
      }
      if (options.allocateStepIndex !== undefined) {
        stepIndex = options.allocateStepIndex();
        executedSteps += 1;
      } else {
        executedSteps += 1;
        stepIndex = executedSteps;
      }
    } else {
      stepIndex = resumeWait.stepIndex;
      pendingResumeWait = undefined;
    }

    const outcome = await runStepExecution({
      runtime: {
        ...forwardRuntimeOptions(runtime),
        workflowAgents: currentWorkflowAgents,
        workflowTimeout: currentWorkflowTimeout,
        workflowRetry: currentWorkflowRetry,
      },
      workflowId: currentWorkflowId,
      stepNode,
      resumeWait,
      stepIndex,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      ...(options.returnContinuationArrays === undefined
        ? {}
        : { returnContinuationArrays: options.returnContinuationArrays }),
      ...(options.executionSignal === undefined
        ? {}
        : { executionSignal: options.executionSignal }),
      splitPostContinuations: splitPostContinuationsForCurrentFrames,
    });

    if (outcome.kind === "result") {
      return outcome.result.status === "split"
        ? { ...outcome.result, workflowContext: currentWorkflowContext() }
        : outcome.result;
    }

    node = outcome.node;
    source = outcome.source;
  }
}
