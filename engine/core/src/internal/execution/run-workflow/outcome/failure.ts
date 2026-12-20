import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import { createEvent } from "../../../run-store/events/events.js";
import type { RunOutcomeContext } from "./outcome.types.js";

/**
 * The failure decision: emit `workflow.failed` best-effort (the reported
 * outcome must survive an unwritable trail) and return the failure result.
 */
export async function failRun(
  context: RunOutcomeContext,
  failure: Failure,
  message?: string,
  options: { readonly emit?: boolean } = {},
): Promise<{
  readonly status: "failure";
  readonly runId: string;
  readonly runDir: string;
  readonly failure: Failure;
  readonly events: readonly Event[];
}> {
  if (options.emit !== false) {
    await context.emitBestEffort(
      createEvent({
        runId: context.runId,
        workflowId: context.workflowId,
        type: "workflow.failed",
        payload: {
          failure,
          ...(message === undefined ? {} : { message }),
        },
      }),
    );
  }
  return {
    status: "failure",
    runId: context.runId,
    runDir: context.runDir,
    failure,
    events: context.events,
  };
}
