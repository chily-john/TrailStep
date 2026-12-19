import type { PlainObject } from "../../../../json/json.js";
import { normalizeShape } from "../../../authoring/shape/shape.js";
import type { ContinuationResult, StepNode } from "../../../authoring/step/step.js";
import { isDoneNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import { readCancellationMarker } from "../../cancellation/cancellation.js";
import { stepExecutionFailure } from "../../failures/failures.js";
import type { WorkflowInvocationFrame } from "./run-continuation.types.js";
import { runStepExecution } from "./run-step-execution.js";
import type { RunContinuationOptions, RunContinuationResult } from "./step/step.js";
import {
  continuationFailure,
  errorMessage,
  failureFromError,
  shapeContinuationNode,
} from "./step/step.js";
import {
  splitPostContinuationForInvocationFrames,
  splitPostContinuations,
} from "./workflow-invocation.js";

export type {
  ResumeWaitOptions,
  RunContinuationOptions,
  RunContinuationResult,
} from "./step/step.js";
export {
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

export async function runContinuation(
  options: RunContinuationOptions,
): Promise<RunContinuationResult> {
  let node: ContinuationResult = options.node;
  let source = options.initialSource;
  // A resumed run's newly-dispatched steps must continue the on-disk step
  // index sequence from where the original run left off (every step.started
  // ever recorded, successful or failed), not restart at 1 -- otherwise their
  // artifact directories collide with/shadow the pre-resume steps' dirs.
  let executedSteps = options.initialExecutedSteps ?? 0;
  let pendingResumeWait = options.resumeWait;
  const trailstepConfig = options.trailstepConfig;
  const invocationFrames: WorkflowInvocationFrame[] = [];
  let currentWorkflowId = options.workflowId;
  let currentWorkflowAgents = options.workflowAgents;
  let currentWorkflowTimeout = options.workflowTimeout;
  let currentWorkflowRetry = options.workflowRetry;
  let currentWorkflowOutputSchema: ReturnType<typeof normalizeShape> | undefined;

  const splitPostContinuationsForCurrentFrames = (
    postContinuation:
      | ((output: PlainObject) => ContinuationResult | Promise<ContinuationResult>)
      | undefined,
  ) =>
    splitPostContinuations(
      postContinuation,
      splitPostContinuationForInvocationFrames(
        invocationFrames,
        currentWorkflowOutputSchema,
        currentWorkflowId,
      ),
    );

  runLoop: while (true) {
    const pendingCancellation = await readCancellationMarker(options.runDir);
    if (pendingCancellation !== undefined) {
      return { status: "cancelled", cancellation: pendingCancellation };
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

        currentWorkflowId = frame.workflowId;
        currentWorkflowAgents = frame.workflowAgents;
        currentWorkflowTimeout = frame.workflowTimeout;
        currentWorkflowRetry = frame.workflowRetry;
        currentWorkflowOutputSchema = frame.workflowOutputSchema;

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
      currentWorkflowId = invocation.workflow.id;
      currentWorkflowAgents = invocation.workflow.agents ?? {};
      currentWorkflowTimeout = invocation.workflow.timeout;
      currentWorkflowRetry = invocation.workflow.retry;
      currentWorkflowOutputSchema = invocation.workflow.outputShape
        ? normalizeShape(invocation.workflow.outputShape)
        : invocation.workflow.output === undefined
          ? undefined
          : normalizeShape(invocation.workflow.output);
      node = invocation.workflow.start(input);
      source = `workflow.start for workflow ${invocation.workflow.id}`;
      continue;
    }

    const shaped = shapeContinuationNode(node, {
      source,
      ...(options.returnContinuationArrays === undefined
        ? {}
        : { returnContinuationArrays: options.returnContinuationArrays }),
      splitPostContinuations: splitPostContinuationsForCurrentFrames,
    });
    if (shaped.kind === "result") {
      return shaped.result;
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

    let stepIndex: number;
    if (resumeWait === undefined) {
      if (executedSteps >= options.maxSteps) {
        return {
          status: "failure",
          failure: stepExecutionFailure(
            new Error(`workflow exceeded maxSteps guard (${options.maxSteps})`),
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
      options,
      stepNode,
      resumeWait,
      stepIndex,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      currentWorkflowId,
      currentWorkflowAgents,
      currentWorkflowTimeout,
      currentWorkflowRetry,
      trailstepConfig,
      splitPostContinuations: splitPostContinuationsForCurrentFrames,
    });

    if (outcome.kind === "result") {
      return outcome.result;
    }

    node = outcome.node;
    source = outcome.source;
  }
}
