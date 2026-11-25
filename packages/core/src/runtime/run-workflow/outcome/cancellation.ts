import type { Event } from "../../../contracts/events/events.types.js";
import { createEvent, selectCurrentLifecycleCycle } from "../../../internal/run-store/events/events.js";
import {
  type CancellationMarker,
  cancellationPayload,
  clearCancellationMarker,
} from "../../cancellation/cancellation.js";
import type { RunOutcomeContext } from "./outcome.types.js";

/**
 * The cancellation decision.
 *
 * Only the current cancellation cycle counts: a run that was resumed after an
 * earlier cancellation must emit fresh cancel events for this cycle.
 */
export async function cancelRun(
  context: RunOutcomeContext,
  cancellation: CancellationMarker,
): Promise<{
  readonly status: "cancelled";
  readonly runId: string;
  readonly runDir: string;
  readonly cancellation: CancellationMarker;
  readonly events: readonly Event[];
}> {
  const cycleEvents = selectCurrentLifecycleCycle(context.events);
  if (!cycleEvents.some((event) => event.type === "workflow.cancelRequested")) {
    await context.emitBestEffort(
      createEvent({
        runId: context.runId,
        workflowId: context.workflowId,
        type: "workflow.cancelRequested",
        payload: cancellationPayload(cancellation),
      }),
    );
  }

  if (!cycleEvents.some((event) => event.type === "workflow.cancelled")) {
    await context.emitBestEffort(
      createEvent({
        runId: context.runId,
        workflowId: context.workflowId,
        type: "workflow.cancelled",
        payload: cancellationPayload(cancellation),
      }),
    );
  }

  // The marker is a PENDING REQUEST, not a record of the cancellation: the
  // event trail (workflow.cancelRequested + workflow.cancelled) is the
  // record. Once the runtime has acted on the cancellation and the run ends
  // cancelled, the marker is removed so a later cancel/continue/retry can
  // tell "requested but not yet acted on" from "already honoured and the
  // run is over".
  await clearCancellationMarker(context.runDir);

  return {
    status: "cancelled",
    runId: context.runId,
    runDir: context.runDir,
    cancellation,
    events: context.events,
  };
}
