import type { Event } from "../../../contracts/events/events.types.js";
import { isRecord } from "../../../json/json.js";

/** A wait whose branch could not be matched to a legacy cancellation. */
export interface WaitCancellationAmbiguity {
  /** Wait.started event that is neither provably resolved nor safely answerable. */
  readonly wait: Event;
  /** Later step.cancelled event without branch identity that could belong to another branch. */
  readonly cancellation: Event;
}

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

/** One unresolved wait in the single event fold. */
export interface FoldWaitRecord {
  /** Wait.started event; absent only when a public RunState is seeded directly. */
  readonly event?: Event;
  /** Position of the wait.started event in the folded trail. */
  readonly eventIndex: number;
  readonly branchId: string;
  readonly waitKey?: string;
  readonly stepId?: string;
  readonly waitId?: string;
  readonly kind?: string;
  readonly message?: string;
  readonly answerFile?: string;
  /** Latest legacy unscoped cancellation that makes a branch wait ambiguous. */
  readonly ambiguousWith?: Event;
}

function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function waitRecordFromStartedEvent(event: Event, eventIndex: number): FoldWaitRecord | undefined {
  const waitId = payloadString(event.payload, "waitId");
  const waitKey = waitEventKey(event);
  if (waitKey === undefined && waitId === undefined) {
    return undefined;
  }
  const artifactPaths = event.payload.artifactPaths;
  const answerFile =
    isRecord(artifactPaths) && typeof artifactPaths.answerFile === "string"
      ? artifactPaths.answerFile
      : undefined;
  const message = payloadString(event.payload, "message");
  const kind = payloadString(event.payload, "kind");
  return {
    event,
    eventIndex,
    branchId: waitEventBranchId(event),
    ...(waitKey === undefined ? {} : { waitKey }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    ...(waitId === undefined ? {} : { waitId }),
    ...(kind === undefined ? {} : { kind }),
    ...(message === undefined ? {} : { message }),
    ...(answerFile === undefined ? {} : { answerFile }),
  };
}

/**
 * Update unresolved wait records for one event. This is the single home for
 * wait resolution, wait restart/replacement, and legacy unscoped cancellation
 * ambiguity; every wait query and the run-state fold read its result.
 */
export function foldWaitRecords(
  records: readonly FoldWaitRecord[],
  event: Event,
  eventIndex: number,
): readonly FoldWaitRecord[] {
  switch (event.type) {
    case "workflow.started":
      return [];
    case "wait.started": {
      const record = waitRecordFromStartedEvent(event, eventIndex);
      if (record === undefined) {
        return records;
      }
      const isRestartedCheckWait = record.kind === "check" && record.stepId !== undefined;
      const remaining = records.filter((wait) => {
        // Legacy ambiguities are not superseded by a later same-key or check
        // restart; they remain withheld until a resolution or branch cancel.
        if (wait.ambiguousWith !== undefined) {
          return true;
        }
        if (record.waitKey !== undefined && wait.waitKey === record.waitKey) {
          return false;
        }
        return !(
          isRestartedCheckWait &&
          wait.branchId === record.branchId &&
          wait.stepId === record.stepId
        );
      });
      return [...remaining, record];
    }
    case "wait.satisfied":
    case "wait.failed": {
      const waitKey = waitEventKey(event);
      if (waitKey === undefined) {
        return records;
      }
      return records.filter((wait) => wait.waitKey !== waitKey);
    }
    case "step.cancelled": {
      if (event.stepId === undefined) {
        return records;
      }
      const stepId = event.stepId;
      const explicitBranchId = readEventBranchId(event);
      if (explicitBranchId !== undefined) {
        return records.filter(
          (wait) => !(wait.stepId === stepId && wait.branchId === explicitBranchId),
        );
      }
      const next: FoldWaitRecord[] = [];
      for (const wait of records) {
        if (wait.stepId !== stepId) {
          next.push(wait);
          continue;
        }
        if (wait.branchId === "root") {
          continue;
        }
        next.push({ ...wait, ambiguousWith: event });
      }
      return next;
    }
    default:
      return records;
  }
}

/** Drop pending waits for a branch whose folded status is no longer waiting. */
export function clearBranchWaitRecords(
  records: readonly FoldWaitRecord[],
  branchId: string,
): readonly FoldWaitRecord[] {
  return records.filter((wait) => wait.branchId !== branchId);
}

/** Unresolved waits safe to present as pending (legacy ambiguous waits withheld). */
function pendingWaitRecords(records: readonly FoldWaitRecord[]): FoldWaitRecord[] {
  return records.filter((wait) => wait.ambiguousWith === undefined);
}

/** Wait.started events for the given records, in fold order. */
export function waitEventsFromRecords(records: readonly FoldWaitRecord[]): Event[] {
  const events: Event[] = [];
  for (const record of records) {
    if (record.event !== undefined) {
      events.push(record.event);
    }
  }
  return events;
}

/** Unresolved wait.started events in trail order, including superseded cycles. */
export function pendingWaitEventsFromRecords(records: readonly FoldWaitRecord[]): Event[] {
  return waitEventsFromRecords(pendingWaitRecords(records));
}

/** Legacy unscoped-cancellation ambiguities in trail order. */
export function waitAmbiguitiesFromRecords(
  records: readonly FoldWaitRecord[],
): WaitCancellationAmbiguity[] {
  const ambiguities: WaitCancellationAmbiguity[] = [];
  for (const record of records) {
    if (record.event !== undefined && record.ambiguousWith !== undefined) {
      ambiguities.push({ wait: record.event, cancellation: record.ambiguousWith });
    }
  }
  return ambiguities;
}

/**
 * Pending wait records in the current lifecycle-cycle view: waits after the
 * most recent reopen plus pre-reopen waits whose branch is still folded as
 * waiting (an unanswered parallel sibling kept parked across a continue).
 */
export function currentWaitRecords(
  records: readonly FoldWaitRecord[],
  cycleStartIndex: number,
  waitingBranchIds: ReadonlySet<string>,
): FoldWaitRecord[] {
  return pendingWaitRecords(records).filter(
    (wait) => wait.eventIndex >= cycleStartIndex || waitingBranchIds.has(wait.branchId),
  );
}

/** Public RunState.pendingWaits projection for the given records. */
export function toPublicPendingWaits(records: readonly FoldWaitRecord[]): readonly {
  readonly stepId?: string;
  readonly waitId?: string;
  readonly branchId: string;
  readonly waitKey?: string;
  readonly message?: string;
  readonly answerFile?: string;
}[] {
  return records.map((wait) => ({
    ...(wait.stepId === undefined ? {} : { stepId: wait.stepId }),
    ...(wait.waitId === undefined ? {} : { waitId: wait.waitId }),
    branchId: wait.branchId,
    ...(wait.waitKey === undefined ? {} : { waitKey: wait.waitKey }),
    ...(wait.message === undefined ? {} : { message: wait.message }),
    ...(wait.answerFile === undefined ? {} : { answerFile: wait.answerFile }),
  }));
}
