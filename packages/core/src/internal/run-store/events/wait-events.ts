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
import { createEvent } from "./create-run-event.js";
import { findLifecycleCycleStartIndex, selectCurrentLifecycleCycle } from "./lifecycle-cycle.js";

/** Explicit branch identity recorded on an event payload, or undefined for the implicit root branch. */
export function readEventBranchId(event: Event): string | undefined {
  return typeof event.payload.branchId === "string" && event.payload.branchId.length > 0
    ? event.payload.branchId
    : undefined;
}

/** Branch identity of a wait event; events without a branch belong to the implicit root branch. */
export function waitEventBranchId(event: Event): string {
  return readEventBranchId(event) ?? "root";
}

/** Collision-free wait identity encoding for arbitrary branch/step/wait/path bytes. */
function encodeWaitKey(parts: readonly string[]): string {
  // JSON tuple encoding distinguishes branch ids containing `:` from earlier
  // colon-delimited legacy keys; reader-side compatibility is carried by the
  // event fields themselves, so old trails compute the same safe keys.
  return JSON.stringify(parts);
}

/**
 * Wait identity used to match a wait.started event with its resolution
 * (wait.satisfied / wait.failed). Undefined when the event carries no usable
 * identity (no answer file and no step+wait id).
 */
export function waitEventKey(event: Event): string | undefined {
  // Branch identity is part of the wait identity so that same-id waits on
  // different parallel branches never resolve each other. Events from
  // non-parallel runs carry no branchId and belong to the implicit root branch.
  const branchId = waitEventBranchId(event);
  const artifactPaths = event.payload.artifactPaths;
  if (isRecord(artifactPaths) && typeof artifactPaths.answerFile === "string") {
    return encodeWaitKey(["wait", branchId, "answer", artifactPaths.answerFile]);
  }

  const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : undefined;
  return event.stepId && waitId
    ? encodeWaitKey(["wait", branchId, "step", event.stepId, waitId])
    : undefined;
}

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

/** A wait whose branch could not be matched to a legacy cancellation. */
export interface WaitCancellationAmbiguity {
  /** Wait.started event that is neither provably resolved nor safely answerable. */
  readonly wait: Event;
  /** Later step.cancelled event without branch identity that could belong to another branch. */
  readonly cancellation: Event;
}

interface WaitEventScan {
  /** Unresolved waits that are safe to expose as answerable/continuable. */
  readonly pending: Event[];
  /** Unresolved waits whose legacy cancellation cannot be attributed to their branch. */
  readonly ambiguities: WaitCancellationAmbiguity[];
}

/**
 * Resolve waits in one pass.
 *
 * A wait is resolved by a later `wait.satisfied` / `wait.failed` with the same
 * wait identity, or by a later `step.cancelled` for the same step and branch.
 * Cancellation-to-wait matching requires:
 *
 * - the same `stepId` as the wait;
 * - the same branch identity, where an absent `branchId` on both sides is the
 *   implicit root branch and an explicit cancellation `branchId` must equal
 *   the wait's branch;
 * - a strictly later event, so a cancellation never erases a new wait started
 *   after it.
 *
 * A legacy `step.cancelled` without branch identity can only be attributed to
 * the implicit root branch. It must never resolve an arbitrary parallel
 * branch's wait: that wait stays unresolved but is reported as an ambiguity
 * instead of being silently treated as answerable or as cancelled.
 */
function scanWaitEvents(events: readonly Event[]): WaitEventScan {
  // Last wait.satisfied/wait.failed index per wait key.
  const lastWaitResolutionIndex = new Map<string, number>();
  // Latest wait.started index per wait key, plus the latest check-wait start
  // per branch+step: a check wait that returns pending again on continue (same
  // or new id) supersedes its earlier unresolved start instead of leaving
  // duplicate or dead pending waits. Non-check synthetic/multi-wait trails keep
  // their independent pending starts.
  const lastWaitStartedIndex = new Map<string, number>();
  const lastCheckStartedByBranchStep = new Map<string, number>();
  // Last branch-scoped step.cancelled index per `stepId\0branchId`.
  const lastBranchCancellationIndex = new Map<string, number>();
  // Last legacy unscoped step.cancelled per stepId.
  const lastUnscopedCancellation = new Map<
    string,
    { readonly index: number; readonly event: Event }
  >();

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) {
      continue;
    }
    if (event.type === "wait.started") {
      const key = waitEventKey(event);
      if (key !== undefined) {
        lastWaitStartedIndex.set(key, index);
      }
      if (event.stepId !== undefined && event.payload.kind === "check") {
        lastCheckStartedByBranchStep.set(`${waitEventBranchId(event)}\u0000${event.stepId}`, index);
      }
      continue;
    }
    if (event.type === "wait.satisfied" || event.type === "wait.failed") {
      const key = waitEventKey(event);
      if (key !== undefined) {
        lastWaitResolutionIndex.set(key, index);
      }
      continue;
    }
    if (event.type !== "step.cancelled" || event.stepId === undefined) {
      continue;
    }
    const branchId = readEventBranchId(event);
    if (branchId === undefined) {
      lastUnscopedCancellation.set(event.stepId, { index, event });
      continue;
    }
    lastBranchCancellationIndex.set(`${event.stepId}\u0000${branchId}`, index);
  }

  const pending: Event[] = [];
  const ambiguities: WaitCancellationAmbiguity[] = [];
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event?.type !== "wait.started") {
      continue;
    }

    const key = waitEventKey(event);
    const waitBranchId = waitEventBranchId(event);
    const stepId = event.stepId;
    const unscopedCancellation =
      stepId === undefined ? undefined : lastUnscopedCancellation.get(stepId);
    const branchCancellationIndex =
      stepId === undefined
        ? undefined
        : lastBranchCancellationIndex.get(`${stepId}\u0000${waitBranchId}`);
    // An unscoped cancellation is root-only, so it also resolves an explicitly
    // decorated root wait without changing the implicit-root behavior.
    const cancellationIndex =
      waitBranchId === "root" && unscopedCancellation !== undefined
        ? Math.max(branchCancellationIndex ?? -1, unscopedCancellation.index)
        : (branchCancellationIndex ?? -1);
    const waitResolutionIndex = key === undefined ? -1 : (lastWaitResolutionIndex.get(key) ?? -1);
    const resolutionIndex = Math.max(waitResolutionIndex, cancellationIndex);

    if (resolutionIndex > index) {
      continue;
    }

    if (
      waitBranchId !== "root" &&
      unscopedCancellation !== undefined &&
      unscopedCancellation.index > index
    ) {
      ambiguities.push({ wait: event, cancellation: unscopedCancellation.event });
      continue;
    }

    if (key !== undefined && (lastWaitStartedIndex.get(key) ?? -1) > index) {
      continue;
    }
    if (
      stepId !== undefined &&
      (lastCheckStartedByBranchStep.get(`${waitBranchId}\u0000${stepId}`) ?? -1) > index
    ) {
      continue;
    }

    pending.push(event);
  }

  return { pending, ambiguities };
}

/**
 * Every unresolved wait.started event that is safe to present as pending and
 * answerable, in event order.
 *
 * A wait is resolved by a later wait.satisfied/wait.failed carrying the same
 * wait identity (`waitEventKey`), or by a later same-step, same-branch
 * step.cancelled. Same-id waits on different parallel branches stay distinct.
 * A legacy unscoped cancellation never resolves an arbitrary branch wait: that
 * wait is withheld from this list and reported by
 * `listWaitCancellationAmbiguities` instead. This is the one shared
 * pending-wait seam used by the CLI/MCP, resume and the bounded evidence query.
 */
export function listPendingWaits(events: readonly Event[]): Event[] {
  return scanWaitEvents(events).pending;
}

/** Branch ids whose folded status in the trail is currently `waiting`. */
function foldedWaitingBranchIds(events: readonly Event[]): Set<string> {
  const statuses = new Map<string, string>();
  for (const event of events) {
    if (event.type === "branch.created") {
      const branchId = readEventBranchId(event);
      if (branchId !== undefined && !statuses.has(branchId)) {
        statuses.set(branchId, "queued");
      }
      continue;
    }
    if (event.type === "branch.statusChanged") {
      const branchId = readEventBranchId(event);
      const status = event.payload.status;
      if (branchId !== undefined && typeof status === "string") {
        statuses.set(branchId, status);
      }
    }
  }
  const waiting = new Set<string>();
  for (const [branchId, status] of statuses) {
    if (status === "waiting") waiting.add(branchId);
  }
  return waiting;
}

/**
 * Pending waits in the current lifecycle-cycle view of the trail.
 *
 * A reopen (`workflow.resumed` / `workflow.retryStarted`) closes the previous
 * cycle's waits, EXCEPT an unresolved wait on a branch that is still folded as
 * `waiting`. Parallel siblings parked across another branch's continue keep
 * their original `wait.started` identity and stay answerable/observable in the
 * new cycle; a wait on a branch that is no longer waiting (or on a synthetic
 * root wait with no waiting branch) stays hidden as before. Resolutions after
 * the reopen still clear an older wait.
 */
export function listCurrentPendingWaits(events: readonly Event[]): Event[] {
  const pending = listPendingWaits(events);
  const cycleStart = findLifecycleCycleStartIndex(events);
  if (cycleStart === 0) return pending;
  const indexById = new Map<string, number>();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event !== undefined) indexById.set(event.id, index);
  }
  const waitingBranches = foldedWaitingBranchIds(events);
  return pending.filter((event) => {
    const index = indexById.get(event.id) ?? 0;
    return index >= cycleStart || waitingBranches.has(waitEventBranchId(event));
  });
}

/**
 * Unresolved branch waits whose step was later cancelled by a legacy
 * `step.cancelled` event without branch identity.
 *
 * Those waits are deliberately not returned by `listPendingWaits`: the
 * cancellation may have terminated them, but it cannot be attributed to a
 * parallel branch without guessing. Callers that report wait answerability
 * should surface this ambiguity (and preserve the trail) instead of claiming
 * the wait is still answerable or that it was cancelled.
 */
export function listWaitCancellationAmbiguities(
  events: readonly Event[],
): WaitCancellationAmbiguity[] {
  return scanWaitEvents(events).ambiguities;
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
