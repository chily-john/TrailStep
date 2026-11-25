import { normalizeShape } from "../../../internal/authoring/shape/shape.js";
import type { Workflow } from "../../../internal/authoring/workflow/workflow.js";
import type { Event } from "../../../contracts/events/events.types.js";
import type { PlainObject } from "../../../json/json.js";
import { createEvent } from "../../../internal/run-store/events/events.js";
import type { RunOutcomeContext } from "./outcome.types.js";

/**
 * The completion decision: assert the workflow output shape, emit
 * `workflow.completed`, and return the success result.
 */
export async function completeRun<TInput extends PlainObject, TOutput extends PlainObject>(
  context: RunOutcomeContext,
  workflow: Workflow<TInput, TOutput>,
  current: PlainObject,
  message?: string,
): Promise<{
  readonly status: "success";
  readonly runId: string;
  readonly runDir: string;
  readonly output: TOutput;
  readonly events: readonly Event[];
}> {
  const outputSchema = workflow.outputShape
    ? normalizeShape(workflow.outputShape)
    : workflow.output;
  const output = (
    outputSchema ? outputSchema.assert(current, "workflow output") : current
  ) as TOutput;

  await context.emit(
    createEvent({
      runId: context.runId,
      workflowId: context.workflowId,
      type: "workflow.completed",
      payload: {
        output,
        ...(message === undefined ? {} : { message }),
      },
    }),
  );

  return {
    status: "success",
    runId: context.runId,
    runDir: context.runDir,
    output,
    events: context.events,
  };
}
