import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { normalizeShape } from "../../../authoring/shape/shape.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { done } from "../../../authoring/step/step.js";
import type { WorkflowInvocationFrame } from "./run-continuation.types.js";
import type { ContinuationPostHandler } from "./step/step.js";
import { failureFromError } from "./step/step.js";

export type SplitPostContinuation = ContinuationPostHandler;

interface InvocationOutputValidator {
  readonly schema: ReturnType<typeof normalizeShape> | undefined;
  readonly label: string;
}

/**
 * Builds the ordered post-stage chain for a split continuation returned from
 * one or more enclosing workflow invocation frames. Stages run innermost to
 * outermost; each frame's invoked-workflow output schema is asserted against
 * the output flowing into that frame's stage, including frames with no
 * `.post(...)` (their validation is folded into the next stage, or into the
 * final terminal stage when every frame is post-less).
 */
export function splitPostContinuationForInvocationFrames(
  invocationFrames: readonly WorkflowInvocationFrame[],
  currentWorkflowOutputSchema: ReturnType<typeof normalizeShape> | undefined,
  currentWorkflowId: string,
): readonly SplitPostContinuation[] {
  if (invocationFrames.length === 0) {
    return [];
  }

  const frames = [...invocationFrames];
  const stages: SplitPostContinuation[] = [];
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
    stages.push(async (output: PlainObject): Promise<ContinuationResult> => {
      const validated = validateInvocationOutputs(validators, output);
      return await post(validated);
    });
  }

  if (pendingValidators.length > 0) {
    const validators = pendingValidators;
    stages.push(async (output: PlainObject): Promise<ContinuationResult> => {
      return done(validateInvocationOutputs(validators, output));
    });
  }

  return stages;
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

export function splitPostContinuations(
  postContinuation: SplitPostContinuation | undefined,
  invocationPostContinuations: readonly SplitPostContinuation[],
): {
  readonly postContinuation?: SplitPostContinuation;
  readonly afterPostContinuation?: SplitPostContinuation;
  readonly afterPostContinuations?: readonly SplitPostContinuation[];
} {
  const stages: SplitPostContinuation[] = [
    ...(postContinuation === undefined ? [] : [postContinuation]),
    ...invocationPostContinuations,
  ];
  if (stages.length === 0) {
    return {};
  }
  if (stages.length === 1) {
    return { postContinuation: stages[0] };
  }
  const [first, second, ...rest] = stages;
  return {
    ...(first === undefined ? {} : { postContinuation: first }),
    ...(second === undefined ? {} : { afterPostContinuation: second }),
    ...(rest.length === 0 ? {} : { afterPostContinuations: rest }),
  };
}
