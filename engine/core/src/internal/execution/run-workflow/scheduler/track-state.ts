import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelFailurePolicy } from "../../../authoring/step/step.js";
import { createEvent } from "../../../run-store/events/events.js";
import {
  derivedCancellationMarker,
  WorkflowCancellationError,
} from "../../cancellation/cancellation.js";
import type { RunContinuationResult, WaitingWait } from "../../continuation/continuation.js";
import { requestedBranchMetadata } from "./branch-identity.js";
import { admitBranchEvent, TRACK_CANCELLATION_BARRIER_MS } from "./events.js";
import type {
  BranchState,
  BranchStatus,
  SchedulerRuntime,
  TrackTerminalKind,
} from "./scheduler.types.js";

export function createBranchRecord(input: {
  readonly node: ContinuationResult;
  readonly parentBranchId: string | undefined;
  readonly source: string;
  readonly workflowId: string;
  readonly branchId: string;
  readonly joinContinuation: boolean;
}): BranchState {
  const now = new Date().toISOString();
  return {
    branchId: input.branchId,
    ...(input.parentBranchId === undefined ? {} : { parentBranchId: input.parentBranchId }),
    ...(input.joinContinuation ? { joinContinuation: true } : {}),
    ...requestedBranchMetadata(input.node),
    workflowId: input.workflowId,
    createdAt: now,
    updatedAt: now,
    status: "queued",
    source: input.source,
    latestStepIndex: 0,
  };
}

/** The `branch.statusChanged` event emitted for a branch transition. */
function branchStatusChangedEvent(
  identity: { readonly runId: string; readonly workflowId: string },
  branch: BranchState,
): Event {
  return createEvent({
    runId: identity.runId,
    workflowId: identity.workflowId,
    type: "branch.statusChanged",
    payload: {
      branchId: branch.branchId,
      status: branch.status,
      latestStepIndex: branch.latestStepIndex,
      ...(branch.latestStepId === undefined ? {} : { latestStepId: branch.latestStepId }),
      ...(branch.output === undefined ? {} : { output: branch.output }),
      ...(branch.failure === undefined ? {} : { failure: branch.failure }),
      ...(branch.message === undefined ? {} : { message: branch.message }),
      ...(branch.splitSource === undefined ? {} : { splitSource: branch.splitSource }),
      ...(branch.wait === undefined || branch.status !== "waiting" ? {} : { wait: branch.wait }),
      ...(branch.terminalKind === undefined ? {} : { terminalKind: branch.terminalKind }),
      ...(branch.pendingPostJoin === undefined ? {} : { pendingPostJoin: branch.pendingPostJoin }),
    },
  });
}

/** Emit a branch's `branch.statusChanged` event when its observable state changed. */
export async function emitBranchStatus(
  runtime: SchedulerRuntime,
  branch: BranchState,
): Promise<void> {
  const options = runtime.options;
  const event = branchStatusChangedEvent(options, branch);
  if (!admitBranchEvent(runtime, branch, event)) {
    return;
  }
  const snapshot = JSON.stringify(event.payload);
  if (branch.lastEmittedSnapshot === snapshot) {
    return;
  }
  branch.lastEmittedSnapshot = snapshot;
  branch.updatedAt = event.timestamp;
  const writeBranchEvent = options.emitBranchEvent ?? options.emit;
  await writeBranchEvent(event);
}

export function isBranchTerminalStatus(status: BranchStatus): boolean {
  return status === "done" || status === "failed" || status === "cancelled";
}

export function branchSettlementForJoin(
  branch: BranchState,
  failurePolicy: ParallelFailurePolicy,
): PlainObject | undefined {
  if (failurePolicy === "all-settled") {
    return branchSettlementForSummary(branch);
  }
  return branch.status === "done" && branch.output !== undefined ? branch.output : undefined;
}

export function branchSettlementForSummary(branch: BranchState): PlainObject {
  if (branch.status === "failed") {
    return {
      status: "failed",
      ...(branch.failure === undefined ? {} : { failure: branch.failure }),
      ...(branch.message === undefined ? {} : { message: branch.message }),
    };
  }

  return {
    status: branch.status,
    output: branch.output ?? {},
    ...(branch.message === undefined ? {} : { message: branch.message }),
  };
}

export interface ContinuationBranchTransition {
  readonly status: BranchStatus;
  readonly output?: PlainObject;
  readonly failure?: Failure;
  readonly message?: string;
  readonly wait?: WaitingWait;
  readonly terminalKind?: "absoluteDone" | "absoluteFail";
}

/**
 * The single mapping from a continuation terminal result to its branch
 * transition fields. Used by both the scheduler branch runner and the
 * single-continuation handoff status event so both boundaries shape terminal
 * outcomes identically (absolute outcomes collapse to done/failed with their
 * terminal kind retained).
 */
export function continuationResultBranchTransition(
  result: RunContinuationResult,
): ContinuationBranchTransition | undefined {
  switch (result.status) {
    case "success":
      return {
        status: "done",
        output: result.output,
        ...(result.message === undefined ? {} : { message: result.message }),
      };
    case "absoluteSuccess":
      return {
        status: "done",
        output: result.output,
        ...(result.message === undefined ? {} : { message: result.message }),
        terminalKind: "absoluteDone",
      };
    case "failure":
      return {
        status: "failed",
        failure: result.failure,
        ...(result.message === undefined ? {} : { message: result.message }),
      };
    case "absoluteFailure":
      return {
        status: "failed",
        failure: result.failure,
        ...(result.message === undefined ? {} : { message: result.message }),
        terminalKind: "absoluteFail",
      };
    case "waiting":
      return { status: "waiting", wait: result.wait };
    case "cancelled":
      return { status: "cancelled" };
    case "split":
      return undefined;
  }
}

/** Applies a shaped terminal transition to a scheduler branch record. */
export function applyContinuationBranchTransition(
  branch: BranchState,
  transition: ContinuationBranchTransition,
): void {
  branch.status = transition.status;
  switch (transition.status) {
    case "done":
      branch.output = transition.output;
      branch.message = transition.message;
      if (transition.terminalKind !== undefined) {
        branch.terminalKind = transition.terminalKind;
      }
      break;
    case "failed":
      branch.failure = transition.failure;
      branch.message = transition.message;
      if (transition.terminalKind !== undefined) {
        branch.terminalKind = transition.terminalKind;
      }
      break;
    case "waiting":
      branch.wait = transition.wait;
      break;
    case "cancelled":
      break;
  }
}

export function publicTerminalResult(result: RunContinuationResult): RunContinuationResult {
  if (result.status === "absoluteSuccess") {
    return {
      status: "success",
      output: result.output,
      ...(result.message === undefined ? {} : { message: result.message }),
    };
  }

  if (result.status === "absoluteFailure") {
    return {
      status: "failure",
      failure: result.failure,
      ...(result.message === undefined ? {} : { message: result.message }),
    };
  }

  return result;
}

async function cancelQueuedAndPreventableBranches(
  runtime: SchedulerRuntime,
  preservedBranchId?: string,
): Promise<void> {
  runtime.queue.length = 0;
  const now = new Date().toISOString();
  await Promise.all(
    runtime.branches.map(async (branch) => {
      if (branch.branchId !== preservedBranchId && !isBranchTerminalStatus(branch.status)) {
        branch.status = "cancelled";
        delete branch.wait;
        branch.updatedAt = now;
      }
      await emitBranchStatus(runtime, branch);
    }),
  );
}

async function raceWithCancellationBarrier(workers: readonly Promise<void>[]): Promise<void> {
  if (workers.length === 0) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(workers),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TRACK_CANCELLATION_BARRIER_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Single-shot terminalization: records the terminal result and gate state
 * synchronously, aborts in-flight branch execution once, cancels queued and
 * preventable branches, and waits a bounded barrier for sibling workers other
 * than the owner to settle before closing the terminal gate.
 */
export async function terminalizeTrack(
  runtime: SchedulerRuntime,
  result: RunContinuationResult,
  terminal?: { readonly branchId: string; readonly kind: TrackTerminalKind },
  ownerBranchId?: string,
): Promise<void> {
  if (runtime.terminalization !== undefined) {
    return;
  }

  runtime.terminalResult = result;
  runtime.terminalBranchId = terminal?.branchId;
  runtime.terminalKind = terminal?.kind;
  runtime.terminalCancellation = derivedCancellationMarker({
    status: result.status,
    ...(terminal?.kind === undefined ? {} : { terminalKind: terminal.kind }),
    ...(terminal?.branchId === undefined ? {} : { terminalBranchId: terminal.branchId }),
    requestedAt: new Date().toISOString(),
  });
  runtime.queue.length = 0;

  let resolveTerminalization: () => void = () => undefined;
  let rejectTerminalization: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolveTerminalization = resolve;
    rejectTerminalization = reject;
  });
  const terminalization = { promise, phase: "barrier" as "barrier" | "closed" };
  runtime.terminalization = terminalization;

  runtime.trackAbort.abort(new WorkflowCancellationError(runtime.terminalCancellation));

  void (async () => {
    try {
      await cancelQueuedAndPreventableBranches(runtime, terminal?.branchId);
      const own =
        ownerBranchId === undefined ? undefined : runtime.trackedWorkers.get(ownerBranchId);
      const others: Promise<void>[] = [];
      for (const [branchId, worker] of runtime.trackedWorkers) {
        if (branchId === ownerBranchId || worker === own) {
          continue;
        }
        others.push(worker);
      }
      await raceWithCancellationBarrier(others);
      resolveTerminalization();
    } catch (error) {
      rejectTerminalization(error);
    } finally {
      terminalization.phase = "closed";
    }
  })();

  await promise;
}
