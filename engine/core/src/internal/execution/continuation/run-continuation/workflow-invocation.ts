import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import { normalizeShape } from "../../../authoring/shape/shape.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { done } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import type {
  ContinuationPostHandler,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "./step/step.js";
import { failureFromError } from "./step/step.js";

export type SplitPostContinuation = ContinuationPostHandler;

export interface SplitPostStage {
  readonly run: SplitPostContinuation;
  readonly context: WorkflowInvocationContext;
}

interface InvocationOutputValidator {
  readonly schema: ReturnType<typeof normalizeShape> | undefined;
  readonly label: string;
}

/**
 * The one workflow-invocation execution context rule shared by live
 * continuation and completed-history replay: an invoked workflow's own
 * agents/timeout/retry/output schema, or (for the root workflow) the root
 * context whose output schema is asserted at completion rather than by a
 * caller frame.
 */
export function invocationContextForWorkflow<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(workflow: Workflow<TInput, TOutput>): WorkflowInvocationContext {
  const outputSchema = workflow.outputShape
    ? normalizeShape(workflow.outputShape)
    : workflow.output === undefined
      ? undefined
      : normalizeShape(workflow.output);
  return {
    workflowId: workflow.id,
    workflowAgents: workflow.agents ?? {},
    ...(workflow.timeout === undefined ? {} : { workflowTimeout: workflow.timeout }),
    ...(workflow.retry === undefined ? {} : { workflowRetry: workflow.retry }),
    ...(outputSchema === undefined ? {} : { workflowOutputSchema: outputSchema }),
  };
}

export function rootInvocationContextForWorkflow<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(workflow: Workflow<TInput, TOutput>): WorkflowInvocationContext {
  return {
    workflowId: workflow.id,
    workflowAgents: workflow.agents ?? {},
    ...(workflow.timeout === undefined ? {} : { workflowTimeout: workflow.timeout }),
    ...(workflow.retry === undefined ? {} : { workflowRetry: workflow.retry }),
  };
}

/**
 * Builds the ordered post-stage chain for a split continuation returned from
 * one or more enclosing workflow invocation frames. Stages run innermost to
 * outermost; each frame's invoked-workflow output schema is asserted against
 * the output flowing into that frame's stage, including frames with no
 * `.post(...)` (their validation is folded into the next stage, or into the
 * final terminal stage when every frame is post-less). Each stage carries the
 * caller workflow context its returned continuation runs under.
 */
export function splitPostStagesForContinuation(options: {
  readonly postContinuation: SplitPostContinuation | undefined;
  readonly context: WorkflowInvocationContext;
  readonly frames: readonly WorkflowInvocationFrame[];
  readonly currentWorkflowOutputSchema: ReturnType<typeof normalizeShape> | undefined;
  readonly currentWorkflowId: string;
}): readonly SplitPostStage[] {
  const stages: SplitPostStage[] = [];
  if (options.postContinuation !== undefined) {
    stages.push({ run: options.postContinuation, context: options.context });
  }
  stages.push(
    ...splitPostStagesForFrames(
      options.frames,
      options.currentWorkflowOutputSchema,
      options.currentWorkflowId,
    ),
  );
  return stages;
}

export function splitPostStagesForFrames(
  invocationFrames: readonly WorkflowInvocationFrame[],
  currentWorkflowOutputSchema: ReturnType<typeof normalizeShape> | undefined,
  currentWorkflowId: string,
): readonly SplitPostStage[] {
  if (invocationFrames.length === 0) {
    return [];
  }

  const frames = [...invocationFrames];
  const stages: SplitPostStage[] = [];
  let pendingValidators: InvocationOutputValidator[] = [];

  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame === undefined) {
      continue;
    }

    const invokedOutputSchema =
      index === frames.length - 1
        ? currentWorkflowOutputSchema
        : frames[index + 1]?.workflowOutputSchema;
    pendingValidators.push({
      schema: invokedOutputSchema,
      label: `invoked workflow ${frame.invocationWorkflowId ?? currentWorkflowId} output`,
    });

    const post = frame.postContinuation;
    if (post === undefined) {
      continue;
    }

    const validators = pendingValidators;
    pendingValidators = [];
    stages.push({
      run: async (output: PlainObject): Promise<ContinuationResult> => {
        const validated = validateInvocationOutputs(validators, output);
        return await post(validated);
      },
      context: frameInvocationContext(frame),
    });
  }

  if (pendingValidators.length > 0) {
    const validators = pendingValidators;
    stages.push({
      run: async (output: PlainObject): Promise<ContinuationResult> => {
        return done(validateInvocationOutputs(validators, output));
      },
      context: frameInvocationContext(frames[0] as WorkflowInvocationFrame),
    });
  }

  return stages;
}

export function frameInvocationContext(frame: WorkflowInvocationFrame): WorkflowInvocationContext {
  return {
    workflowId: frame.workflowId,
    workflowAgents: frame.workflowAgents,
    ...(frame.workflowTimeout === undefined ? {} : { workflowTimeout: frame.workflowTimeout }),
    ...(frame.workflowRetry === undefined ? {} : { workflowRetry: frame.workflowRetry }),
    ...(frame.workflowOutputSchema === undefined
      ? {}
      : { workflowOutputSchema: frame.workflowOutputSchema }),
  };
}

function validateInvocationOutputs(
  validators: readonly InvocationOutputValidator[],
  output: PlainObject,
): PlainObject {
  let current = output;
  for (const validator of validators) {
    try {
      current =
        validator.schema === undefined
          ? current
          : validator.schema.assert(current, validator.label);
    } catch (error) {
      throw new TrailStepFailureError(failureFromError(error));
    }
  }
  return current;
}

export function splitPostContinuations(stages: readonly SplitPostStage[]): {
  readonly postContinuation?: SplitPostContinuation;
  readonly afterPostContinuation?: SplitPostContinuation;
  readonly afterPostContinuations?: readonly SplitPostContinuation[];
  readonly postStageContexts?: readonly (WorkflowInvocationContext | undefined)[];
} {
  if (stages.length === 0) {
    return {};
  }
  const postStageContexts = stages.map((stage) => stage.context);
  if (stages.length === 1) {
    const [stage] = stages;
    return {
      ...(stage === undefined ? {} : { postContinuation: stage.run }),
      postStageContexts,
    };
  }
  const [first, second, ...rest] = stages;
  return {
    ...(first === undefined ? {} : { postContinuation: first.run }),
    ...(second === undefined ? {} : { afterPostContinuation: second.run }),
    ...(rest.length === 0 ? {} : { afterPostContinuations: rest.map((stage) => stage.run) }),
    postStageContexts,
  };
}
