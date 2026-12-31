import type { Failure } from "../../../../contracts/failures/failures.js";
import { normalizeShape } from "../../../authoring/shape/shape.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isDoneNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import {
  errorMessage,
  failureFromError,
  frameInvocationContext,
  invocationContextForWorkflow,
  type SplitPostStage,
  splitPostStagesForContinuation,
  type WorkflowInvocationContext,
  type WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import { stepExecutionFailure } from "../../failures/failures.js";

export interface ReplayInvocationState {
  readonly frames: WorkflowInvocationFrame[];
  current: WorkflowInvocationContext;
}

export interface ReplayInvocationSnapshot {
  readonly invocationFrames: readonly WorkflowInvocationFrame[];
  readonly workflowContext: WorkflowInvocationContext;
}

export function createReplayInvocationState(options: {
  readonly context: WorkflowInvocationContext;
  readonly frames?: readonly WorkflowInvocationFrame[];
}): ReplayInvocationState {
  return {
    frames: [...(options.frames ?? [])],
    current: options.context,
  };
}

export function snapshotReplayInvocationState(
  state: ReplayInvocationState,
): ReplayInvocationSnapshot {
  return {
    invocationFrames: [...state.frames],
    workflowContext: state.current,
  };
}

/**
 * The shared invocation-frame settle rule used by completed-history replay,
 * mirroring live `runContinuation`'s done-pop and invocation-entry semantics:
 * pop done frames (validating each invoked output against its output schema
 * and invoking the frame's `.post`), and enter workflow invocation nodes
 * (validating the invoked workflow input and pushing the caller frame).
 */
export async function settleReplayContinuation(options: {
  readonly node: ContinuationResult;
  readonly state: ReplayInvocationState;
}): Promise<
  | { readonly status: "success"; readonly node: ContinuationResult }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  let node = options.node;
  const { state } = options;

  replayLoop: while (true) {
    if (isDoneNode(node)) {
      if (state.frames.length === 0) {
        return { status: "success", node };
      }
      let output = node.output;
      const doneMessage = node.message;
      while (state.frames.length > 0) {
        const frame = state.frames.pop();
        if (frame === undefined) {
          break;
        }
        const invocationWorkflowId = frame.invocationWorkflowId;
        try {
          output =
            state.current.workflowOutputSchema === undefined
              ? output
              : state.current.workflowOutputSchema.assert(
                  output,
                  `invoked workflow ${invocationWorkflowId} output`,
                );
        } catch (error) {
          return { status: "failure", failure: failureFromError(error) };
        }

        state.current = frameInvocationContext(frame);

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
          continue replayLoop;
        }

        node = {
          kind: "done",
          output,
          ...(doneMessage === undefined ? {} : { message: doneMessage }),
        };
      }
      return { status: "success", node };
    }

    if (isWorkflowInvocationNode(node)) {
      const invocation = node;
      const inputSchema = invocation.workflow.inputShape
        ? normalizeShape(invocation.workflow.inputShape)
        : invocation.workflow.input;
      let input = invocation.input;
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

      state.frames.push({
        ...state.current,
        invocationWorkflowId: invocation.workflow.id,
        ...(invocation.postContinuation === undefined
          ? {}
          : { postContinuation: invocation.postContinuation }),
      });
      state.current = invocationContextForWorkflow(invocation.workflow);
      node = invocation.workflow.start(input);
      continue;
    }

    return { status: "success", node };
  }
}

/**
 * Reconstructs the ordered post stages for a split continuation reached while
 * the replay state holds the given invocation frames: the split node's own
 * `.post` (when present, running under the current workflow context) followed
 * by each enclosing frame's post chain, innermost to outermost.
 */
export function replaySplitPostStages(options: {
  readonly node: ContinuationResult;
  readonly state: ReplayInvocationState;
}): readonly SplitPostStage[] {
  const nodePost =
    typeof options.node === "object" &&
    options.node !== null &&
    "postContinuation" in options.node &&
    typeof (options.node as { readonly postContinuation?: unknown }).postContinuation === "function"
      ? (options.node as { readonly postContinuation: SplitPostStage["run"] }).postContinuation
      : undefined;
  return splitPostStagesForContinuation({
    postContinuation: nodePost,
    context: options.state.current,
    frames: options.state.frames,
    currentWorkflowOutputSchema: options.state.current.workflowOutputSchema,
    currentWorkflowId: options.state.current.workflowId,
  });
}
