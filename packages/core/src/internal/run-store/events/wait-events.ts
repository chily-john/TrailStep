/**
 * Shared wait-event helpers.
 *
 * Every unresolved wait.started event with the given waitId, in event order.
 * Same-id waits on different parallel branches are distinct waits, so callers
 * that address a wait must disambiguate by branch instead of picking one.
 *
 * These were duplicated in the CLI (`wait-run-helpers.ts`) and the MCP
 * (`run-wait-files.ts`); the MCP package cannot import from the CLI package,
 * so the shared implementation lives in core.
 */

import type { Event } from "../../../contracts/events/events.types.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import { isRecord, type PlainObject } from "../../../json/json.js";
import type { WaitArtifactPaths, WaitContract } from "../artifacts/artifacts.js";
import {
  deriveRunStateFold,
  readEventBranchId,
  type WaitCancellationAmbiguity,
  waitEventBranchId,
  waitEventKey,
} from "../run-state/run-state.js";
import { createEvent } from "./create-run-event.js";
import { selectCurrentLifecycleCycle } from "./lifecycle-cycle.js";

export type { WaitCancellationAmbiguity } from "../run-state/run-state.js";
export { readEventBranchId, waitEventBranchId, waitEventKey };

/** The builder for every wait lifecycle event (`wait.started` / `satisfied` / `failed`). */
type WaitEventBaseOptions = {
  readonly runId: string;
  readonly workflowId: string;
  readonly wait: WaitContract;
  readonly artifactPaths: WaitArtifactPaths;
};

export function createWaitEvent(
  options:
    | (WaitEventBaseOptions & { readonly type: "wait.started" })
    | (WaitEventBaseOptions & { readonly type: "wait.satisfied"; readonly output: PlainObject })
    | (WaitEventBaseOptions & { readonly type: "wait.failed"; readonly failure: Failure }),
): Event {
  const { wait, artifactPaths } = options;
  const payload: PlainObject = {
    waitId: wait.waitId,
    kind: wait.kind,
    ...(wait.message === undefined ? {} : { message: wait.message }),
    phaseIndex: wait.phaseIndex,
    ...(wait.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: wait.retryAfterSeconds }),
    artifactPaths,
  };
  if (options.type === "wait.satisfied") {
    payload.output = options.output;
  } else if (options.type === "wait.failed") {
    payload.failure = options.failure;
  }
  return createEvent({
    runId: options.runId,
    workflowId: options.workflowId,
    stepId: wait.stepId,
    type: options.type,
    payload,
  });
}

/**
 * Every unresolved wait.started event that is safe to present as pending and
 * answerable, in event order. Derived from the single run-state event fold: a
 * wait resolves by a later wait.satisfied/wait.failed with the same identity,
 * by a later same-step, same-branch step.cancelled, or by a check-wait restart.
 * Legacy unscoped cancellations withhold branch waits as ambiguities instead of
 * resolving them silently.
 */
export function listPendingWaits(events: readonly Event[]): Event[] {
  return deriveRunStateFold(events).pendingWaitEvents.slice();
}

/**
 * Pending waits in the current lifecycle-cycle view of the trail. A reopen
 * keeps an unresolved wait on a branch that is still folded as waiting (a
 * parallel sibling parked across another branch's continue); waits on other
 * pre-reopen branches stay hidden. Resolutions after the reopen still clear an
 * older wait.
 */
export function listCurrentPendingWaits(events: readonly Event[]): Event[] {
  return deriveRunStateFold(events).currentPendingWaitEvents.slice();
}

/**
 * Unresolved branch waits whose step was later cancelled by a legacy
 * `step.cancelled` event without branch identity. Those waits are deliberately
 * withheld from pending: the cancellation may have terminated them, but it
 * cannot be attributed to a parallel branch without guessing.
 */
export function listWaitCancellationAmbiguities(
  events: readonly Event[],
): WaitCancellationAmbiguity[] {
  return deriveRunStateFold(events).ambiguities.slice();
}

/** Every unresolved wait.started event with the given waitId, in event order. */
export function findPendingWaitsById(events: readonly Event[], waitId: string): Event[] {
  return listPendingWaits(events).filter((event) => event.payload.waitId === waitId);
}

/**
 * The most recent unresolved wait event, if any.
 *
 * When `branchId` is given (parallel-track scope), only waits that belong to
 * that branch are considered; events without a branchId belong to the
 * implicit root branch. Same-id waits on different branches stay distinct
 * because the wait key embeds the branch identity.
 */
export function findLatestPendingWait(
  events: readonly Event[],
  branchId?: string,
): Event | undefined {
  const pending = listPendingWaits(events);
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const event = pending[index];
    if (event === undefined || typeof event.payload.waitId !== "string") {
      continue;
    }
    if (branchId !== undefined && waitEventBranchId(event) !== branchId) {
      continue;
    }
    return event;
  }
  return undefined;
}

/** The run-relative answer artifact of a wait event, when it has one. */
export function readWaitAnswerFile(event: Event): string | undefined {
  const artifactPaths = event.payload.artifactPaths;
  if (!isRecord(artifactPaths)) {
    return undefined;
  }

  return typeof artifactPaths.answerFile === "string" ? artifactPaths.answerFile : undefined;
}

function readWaitRequestFile(event: Event): string | undefined {
  const artifactPaths = event.payload.artifactPaths;
  if (!isRecord(artifactPaths)) {
    return undefined;
  }

  return typeof artifactPaths.requestFile === "string" ? artifactPaths.requestFile : undefined;
}

/** Outcome of selecting the one pending wait an answer addresses. */
export type WaitAnswerTargetResolution =
  | {
      readonly status: "found";
      readonly wait: Event;
      readonly waitId: string;
      readonly branchId: string;
      readonly answerFile: string;
      readonly requestFile?: string;
    }
  | { readonly status: "not-found"; readonly waitId: string; readonly branchId?: string }
  | {
      readonly status: "ambiguous";
      readonly waitId: string;
      readonly count: number;
      readonly branchIds: readonly string[];
    }
  | {
      readonly status: "legacy-cancel-ambiguous";
      readonly waitId: string;
      readonly branchIds: readonly string[];
    }
  | { readonly status: "no-answer-artifact"; readonly waitId: string; readonly branchId: string };

/**
 * The single wait-answer target selector shared by the CLI and MCP adapters.
 *
 * Looks only at the current lifecycle cycle, refuses to guess among same-id
 * waits on parallel branches, and reports legacy cancellation ambiguities
 * instead of treating them as answerable. Presentation stays with the caller.
 */
export function resolveWaitAnswerTarget(options: {
  readonly events: readonly Event[];
  readonly waitId: string;
  readonly branchId?: string;
}): WaitAnswerTargetResolution {
  const cycleEvents = selectCurrentLifecycleCycle(options.events);
  const pendingWaits = listCurrentPendingWaits(options.events).filter(
    (event) => event.payload.waitId === options.waitId,
  );
  const candidates =
    options.branchId === undefined
      ? pendingWaits
      : pendingWaits.filter((event) => waitEventBranchId(event) === options.branchId);

  if (candidates.length === 0) {
    const ambiguities = listWaitCancellationAmbiguities(cycleEvents).filter(
      (ambiguity) =>
        ambiguity.wait.payload.waitId === options.waitId &&
        (options.branchId === undefined || waitEventBranchId(ambiguity.wait) === options.branchId),
    );
    if (ambiguities.length > 0) {
      return {
        status: "legacy-cancel-ambiguous",
        waitId: options.waitId,
        branchIds: [...new Set(ambiguities.map((ambiguity) => waitEventBranchId(ambiguity.wait)))],
      };
    }
    return {
      status: "not-found",
      waitId: options.waitId,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
    };
  }

  if (candidates.length > 1) {
    return {
      status: "ambiguous",
      waitId: options.waitId,
      count: candidates.length,
      branchIds: [...new Set(candidates.map(waitEventBranchId))],
    };
  }

  const wait = candidates[0];
  if (wait === undefined) {
    return {
      status: "not-found",
      waitId: options.waitId,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
    };
  }

  const branchId = waitEventBranchId(wait);
  const answerFile = readWaitAnswerFile(wait);
  if (answerFile === undefined) {
    return { status: "no-answer-artifact", waitId: options.waitId, branchId };
  }
  const requestFile = readWaitRequestFile(wait);
  return {
    status: "found",
    wait,
    waitId: options.waitId,
    branchId,
    answerFile,
    ...(requestFile === undefined ? {} : { requestFile }),
  };
}

/** Verbatim question text of a wait (the wait.started payload message). */
export function readWaitQuestion(event: Event): string | undefined {
  return typeof event.payload.message === "string" ? event.payload.message : undefined;
}
