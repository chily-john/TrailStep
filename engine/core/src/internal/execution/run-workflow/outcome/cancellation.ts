import { basename } from "node:path";
import type { Event } from "../../../../contracts/events/events.types.js";
import { readRunEvents } from "../../../run-store/artifacts/artifacts.js";
import {
  createEvent,
  findLifecycleTerminalEvent,
  listCurrentPendingWaits,
  readEventBranchId,
  selectCurrentLifecycleCycle,
} from "../../../run-store/events/events.js";
import { acquireRunLock, releaseRunLock } from "../../../run-store/run-lock/run-lock.js";
import { openRunState } from "../../../run-store/run-state/run-state.js";
import {
  type CancellationMarker,
  cancellationPayload,
  clearCancellationMarker,
  readCancellationMarker,
  writeCancellationMarker,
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

export type RequestCancellationOutcome =
  | { readonly status: "terminal"; readonly terminal: "completed" | "failed" | "cancelled" }
  | { readonly status: "already-cancelled" }
  | { readonly status: "requested"; readonly ownerNotified: boolean };

/**
 * The one core cancellation transition for a run directory. Acquires the run
 * lock, folds the trail through the single writer, requests cancellation and
 * terminates pending waits, then releases the lock. When another live process
 * holds the lock, the request is recorded for that owner without appending any
 * event into its trail.
 */
export async function requestCancellation(
  runDir: string,
  reason?: string,
): Promise<RequestCancellationOutcome> {
  const events = await readRunEvents(runDir);
  const cycleEvents = selectCurrentLifecycleCycle(events);
  const terminal = findLifecycleTerminalEvent(cycleEvents)?.state;
  if (terminal !== undefined) {
    return { status: "terminal", terminal };
  }

  const acquired = await acquireRunLock({ runDir, runId: basename(runDir) });
  if (acquired.status === "held") {
    const existing = await readCancellationMarker(runDir);
    if (existing === undefined) {
      await writeCancellationMarker({
        runDir,
        ...(reason === undefined ? {} : { reason }),
        source: "cli",
      });
    }
    return { status: "requested", ownerNotified: true };
  }

  const lock = acquired.lock;
  try {
    const existingMarker = await readCancellationMarker(runDir);
    let marker: CancellationMarker;
    if (existingMarker === undefined) {
      marker = (
        await writeCancellationMarker({
          runDir,
          ...(reason === undefined ? {} : { reason }),
          source: "cli",
        })
      ).marker;
    } else {
      marker = existingMarker;
    }

    const anchor = events.at(-1);
    const workflowId =
      anchor?.workflowId ??
      events.find((event) => event.workflowId !== undefined)?.workflowId ??
      "";
    const runId =
      anchor?.runId ?? events.find((event) => event.runId !== undefined)?.runId ?? basename(runDir);

    const writer = await openRunState({
      runDir,
      runId,
      workflowId,
      owner: { pid: lock.pid, lockNonce: lock.nonce },
    });
    writer.fold(events);

    if (existingMarker !== undefined) {
      if (!cycleEvents.some((event) => event.type === "workflow.cancelRequested")) {
        await writer.apply(
          createEvent({
            runId,
            workflowId,
            type: "workflow.cancelRequested",
            payload: cancellationPayload(marker),
          }),
        );
      }
      if (!cycleEvents.some((event) => event.type === "workflow.cancelled")) {
        await writer.apply(
          createEvent({
            runId,
            workflowId,
            type: "workflow.cancelled",
            payload: cancellationPayload(marker),
          }),
        );
      }
      await writer.settle();
      return { status: "already-cancelled" };
    }

    if (!cycleEvents.some((event) => event.type === "workflow.cancelRequested")) {
      await writer.apply(
        createEvent({
          runId,
          workflowId,
          type: "workflow.cancelRequested",
          payload: cancellationPayload(marker),
        }),
      );
    }

    const cancelledStepBranches = new Set<string>();
    for (const pendingWait of listCurrentPendingWaits(events)) {
      if (pendingWait.stepId === undefined) continue;
      const branchId = readEventBranchId(pendingWait);
      const cancellationKey = `${pendingWait.stepId}\u0000${branchId ?? "root"}`;
      if (cancelledStepBranches.has(cancellationKey)) continue;
      cancelledStepBranches.add(cancellationKey);
      await writer.apply(
        createEvent({
          runId,
          workflowId,
          stepId: pendingWait.stepId,
          type: "step.cancelled",
          payload: {
            ...cancellationPayload(marker),
            ...(branchId === undefined ? {} : { branchId }),
          },
        }),
      );
    }

    if (!cycleEvents.some((event) => event.type === "workflow.cancelled")) {
      await writer.apply(
        createEvent({
          runId,
          workflowId,
          type: "workflow.cancelled",
          payload: cancellationPayload(marker),
        }),
      );
    }
    await writer.settle();
    return { status: "requested", ownerNotified: false };
  } finally {
    await releaseRunLock(runDir, lock).catch(() => undefined);
  }
}
