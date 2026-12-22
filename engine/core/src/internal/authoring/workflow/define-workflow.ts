import type { PlainObject } from "../../../json/json.js";
import { validateRetryPolicy } from "../policies/policies.js";
import { assertSchemaContract, assertShapeInputContract } from "../shape/shape.js";
import type { WorkflowInvocationOptions } from "../step/step.js";
import type { DefinedWorkflow, WorkflowBuilderOptions } from "./workflow.types.js";
import { normalizeWorkflowTags } from "./workflow-tags.js";

export type { DefinedWorkflow, WorkflowBuilderOptions } from "./workflow.types.js";

export function defineWorkflow<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(options: WorkflowBuilderOptions<TInput, TOutput>): DefinedWorkflow<TInput, TOutput> {
  assertBuilderObject(options, "defineWorkflow");
  if (typeof options.start !== "function") {
    throw new TypeError("defineWorkflow requires a start function.");
  }
  if (options.input !== undefined) {
    assertSchemaContract(options.input, "defineWorkflow input");
  }
  if (options.inputShape !== undefined) {
    assertShapeInputContract(options.inputShape, "defineWorkflow inputShape");
  }
  if (options.retry !== undefined) {
    validateRetryPolicy(options.retry);
  }

  const workflow = ((input: TInput, invocationOptions?: WorkflowInvocationOptions) => {
    const makeInvocation = (postContinuation?: (output: TOutput) => unknown) => ({
      kind: "workflowInvocation" as const,
      workflow,
      input,
      ...(invocationOptions === undefined ? {} : { options: invocationOptions }),
      ...(postContinuation === undefined ? {} : { postContinuation }),
      post(continuation: (output: TOutput) => unknown) {
        return makeInvocation(continuation);
      },
    });

    return makeInvocation();
  }) as unknown as DefinedWorkflow<TInput, TOutput>;

  const normalizedOptions =
    options.tags === undefined
      ? options
      : { ...options, tags: normalizeWorkflowTags(options.tags) };
  return Object.assign(workflow, normalizedOptions);
}

function assertBuilderObject(
  value: unknown,
  builderName: string,
): asserts value is { readonly id: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${builderName} requires a single object argument.`);
  }
  if (typeof (value as { readonly id?: unknown }).id !== "string") {
    throw new TypeError(`${builderName} requires an id string.`);
  }
}
