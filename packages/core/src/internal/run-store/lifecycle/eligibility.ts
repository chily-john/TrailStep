import { join } from "node:path";

import type { Event } from "../../../contracts/events/events.types.js";
import { isPlainObject } from "../../../json/json.js";
import {
  findLifecycleTerminalEvent,
  type LifecycleTerminalState,
  readBoundedTextFile,
  selectCurrentLifecycleCycle,
} from "../events/events.js";
import {
  observeRunLock,
  type RunLockObservation,
  type RunLockOwnerState,
} from "../run-lock/run-lock.js";
import { readTrackStateSignal } from "../summaries/summaries.js";
import { readStoragePinState } from "./pin.js";

/**
 * A storage-eligibility read is deliberately bounded. A trail larger than this
 * budget is preserved instead of being automatically archived or deleted. D4
 * prefers a missed cleanup over a destructive action under unread evidence.
 */
const STORAGE_EVENTS_MAX_BYTES = 64 * 1024 * 1024;
const STORAGE_TRACK_MAX_BYTES = 256 * 1024;

export type StorageEventReadStatus =
  | "complete"
  | "missing"
  | "partial"
  | "malformed"
  | "unreadable"
  | "aborted";

export type StorageTrackObservation = "missing" | "readable" | "unreadable";

export type StorageLockObservation = "missing" | RunLockOwnerState | "malformed" | "unreadable";

export type StorageEligibilityCode =
  | "eligible"
  | "events-missing"
  | "events-partial"
  | "events-malformed"
  | "events-unreadable"
  | "events-aborted"
  | "eventless-terminal-track"
  | "terminal-missing"
  | "track-missing"
  | "track-unreadable"
  | "pinned"
  | "pin-unreadable"
  | "lock-live"
  | "lock-owner-unknown"
  | "lock-malformed"
  | "lock-unreadable";

/**
 * Result of the storage mutation gate. `eligible` is true only when a
 * current-cycle terminal event, a readable track, an unpinned run and safety
 * proof for ownership all hold. `eventRead`, `track` and `lock` keep absent
 * evidence distinct from unreadable/ambiguous evidence for diagnostics.
 */
export interface StorageEligibilityAssessment {
  readonly eligible: boolean;
  readonly code: StorageEligibilityCode;
  readonly message: string;
  readonly eventRead: StorageEventReadStatus;
  readonly track: StorageTrackObservation;
  readonly lock: StorageLockObservation;
  readonly terminalState?: LifecycleTerminalState;
  readonly terminalEvent?: Event;
  readonly workflowId?: string;
  readonly lastTimestamp?: string;
}

interface StorageEventRead {
  readonly status: StorageEventReadStatus;
  readonly events: readonly Event[];
  readonly message?: string;
}

/**
 * Explicitly assess whether a hot run may be automatically archived/deleted.
 *
 * A current-cycle terminal workflow event is the lifecycle proof. D4 then adds
 * conservative mutation-gate checks: the event trail must have been read
 * strictly and completely, the track must be present and readable, the run
 * must be unpinned, and ownership must be proved absent. The track is required
 * for this gate only; it is not lifecycle truth, and a terminal event plus an
 * unreadable track stays preserved until D6 defines a recovery protocol.
 *
 * Absent evidence is reported distinctly from unreadable/ambiguous evidence.
 * Callers must not treat any ineligible result as terminal or recoverable.
 */
export async function assessStorageEligibility(options: {
  readonly runDir: string;
  readonly signal?: AbortSignal;
}): Promise<StorageEligibilityAssessment> {
  const readOptions = options.signal === undefined ? {} : { signal: options.signal };
  const [eventRead, trackSignal, pinState, lockObservation] = await Promise.all([
    readStorageEvents(options.runDir, options.signal),
    readTrackStateSignal(options.runDir, {
      maxBytes: STORAGE_TRACK_MAX_BYTES,
      ...readOptions,
    }),
    readStoragePinState(options.runDir),
    observeRunLock(options.runDir),
  ]);

  const track: StorageTrackObservation =
    trackSignal.present === false ? "missing" : trackSignal.readable ? "readable" : "unreadable";
  const lock = projectLockObservation(lockObservation);
  const terminal =
    eventRead.status === "complete"
      ? findLifecycleTerminalEvent(selectCurrentLifecycleCycle(eventRead.events))
      : undefined;
  const lastEvent = eventRead.events.at(-1);
  const workflowId = terminal?.event.workflowId ?? lastEvent?.workflowId;
  const eventlessTerminalTrack =
    (eventRead.status === "missing" ||
      (eventRead.status === "complete" && eventRead.events.length === 0)) &&
    track === "readable" &&
    isTerminalTrackState(trackSignal.status);

  const base = {
    eventRead: eventRead.status,
    track,
    lock,
    ...(terminal === undefined
      ? {}
      : { terminalState: terminal.state, terminalEvent: terminal.event }),
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(lastEvent?.timestamp === undefined ? {} : { lastTimestamp: lastEvent.timestamp }),
  } as const;
  const ineligible = (
    code: StorageEligibilityCode,
    message: string,
  ): StorageEligibilityAssessment => ({ ...base, eligible: false, code, message });

  if (eventlessTerminalTrack) {
    return ineligible(
      "eventless-terminal-track",
      "A terminal track without a current-cycle terminal workflow event is not storage proof (D-LOCK-2).",
    );
  }

  switch (eventRead.status) {
    case "aborted":
      return ineligible(
        "events-aborted",
        eventRead.message ?? "The event trail read was aborted, so eligibility is unknown.",
      );
    case "missing":
      return ineligible(
        "events-missing",
        "The event trail is missing, so no current-cycle terminal event can be proved.",
      );
    case "partial":
      return ineligible(
        "events-partial",
        eventRead.message ?? "The event trail was not read completely.",
      );
    case "malformed":
      return ineligible(
        "events-malformed",
        eventRead.message ?? "The event trail contains malformed data.",
      );
    case "unreadable":
      return ineligible(
        "events-unreadable",
        eventRead.message ?? "The event trail could not be read.",
      );
    case "complete":
      break;
  }

  if (terminal === undefined) {
    return ineligible(
      "terminal-missing",
      "No current-cycle terminal workflow event was found. A parked failure, wait, cancellation request, reopened cycle or terminal track alone is not terminal proof.",
    );
  }

  if (track === "missing") {
    return ineligible(
      "track-missing",
      "The run track is missing, so this conservative D4 mutation gate cannot prove eligibility.",
    );
  }
  if (track === "unreadable") {
    return ineligible(
      "track-unreadable",
      "The run track is present but unreadable, so storage cannot prove eligibility.",
    );
  }

  if (pinState === "pinned") {
    return ineligible("pinned", "The run is pinned.");
  }
  if (pinState === "unreadable") {
    return ineligible("pin-unreadable", "The pin marker could not be read.");
  }

  switch (lockObservation.status) {
    case "missing":
      return {
        ...base,
        eligible: true,
        code: "eligible",
        message:
          "Current-cycle terminal event, readable track, unpinned run and proved-absent ownership.",
      };
    case "observed":
      if (lockObservation.owner === "dead") {
        return {
          ...base,
          eligible: true,
          code: "eligible",
          message:
            "Current-cycle terminal event, readable track, unpinned run and a dead lock owner (pid-only proof).",
        };
      }
      if (lockObservation.owner === "live") {
        return ineligible("lock-live", "A live process holds the run lock.");
      }
      return ineligible(
        "lock-owner-unknown",
        "The run lock has an unassessable owner, so ownership is not proved absent.",
      );
    case "malformed":
      return ineligible("lock-malformed", lockObservation.message);
    case "unreadable":
      return ineligible("lock-unreadable", lockObservation.message);
  }
}

function projectLockObservation(observation: RunLockObservation): StorageLockObservation {
  switch (observation.status) {
    case "missing":
      return "missing";
    case "observed":
      return observation.owner;
    case "malformed":
      return "malformed";
    case "unreadable":
      return "unreadable";
  }
}

function isTerminalTrackState(status: string | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/**
 * Strict storage-facing event read. Unlike `readRunEvents`, this never skips a
 * malformed line: a present-but-malformed or torn trail is reported instead of
 * looking eventless. A missing file, a byte-budget truncation and an abort are
 * distinct outcomes so a caller can tell absent evidence from unread evidence.
 */
async function readStorageEvents(
  runDir: string,
  signal: AbortSignal | undefined,
): Promise<StorageEventRead> {
  const eventsPath = join(runDir, "events.jsonl");
  const read = await readBoundedTextFile(eventsPath, {
    maxBytes: STORAGE_EVENTS_MAX_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });

  if (read.status === "missing") {
    return { status: "missing", events: [] };
  }
  if (read.status === "unreadable") {
    return {
      status: "unreadable",
      events: [],
      message: `The event trail at ${eventsPath} could not be read.`,
    };
  }
  if (read.aborted) {
    return {
      status: "aborted",
      events: [],
      message: "The event trail read was aborted, so eligibility is unknown.",
    };
  }
  if (read.truncated) {
    return {
      status: "partial",
      events: [],
      message: `The event trail is larger than the ${STORAGE_EVENTS_MAX_BYTES}-byte storage eligibility budget.`,
    };
  }

  const lines = read.text.split("\n");
  const hasTrailingNewline = read.text.endsWith("\n");
  const events: Event[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.trim().length === 0) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (index === lines.length - 1 && !hasTrailingNewline) {
        return {
          status: "partial",
          events: [],
          message: `The event trail ends with an unfinished line ${index + 1}.`,
        };
      }
      return {
        status: "malformed",
        events: [],
        message: `The event trail has malformed JSON at line ${index + 1}.`,
      };
    }

    if (!isStorageEvent(parsed)) {
      return {
        status: "malformed",
        events: [],
        message: `The event trail has a non-event record at line ${index + 1}.`,
      };
    }
    events.push(parsed);
  }

  return { status: "complete", events };
}

function isStorageEvent(value: unknown): value is Event {
  if (!isPlainObject(value)) {
    return false;
  }
  const candidate = value as {
    readonly id?: unknown;
    readonly type?: unknown;
    readonly timestamp?: unknown;
    readonly payload?: unknown;
  };
  return (
    typeof candidate.id === "string" &&
    typeof candidate.type === "string" &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.payload === "object" &&
    candidate.payload !== null
  );
}

/**
 * Refuse to mutate a run whose owner is not proved absent. Used by explicit
 * operator deletion, which may target non-terminal runs but must not guess
 * ownership from malformed/unreadable lock data.
 *
 * Known limitation (TOCTOU): the lock observation and the caller's subsequent
 * rename or removal are not one atomic operation. D5 owns that protocol.
 *
 * Known limitation (reused pid): liveness is pid-only, so a stale `run.lock`
 * whose pid was recycled by an unrelated live process blocks mutation forever.
 * D7b owns stronger process-start identity.
 */
export async function assertRunOwnershipProvedAbsent(
  runDir: string,
  runId: string,
  action: "archived" | "deleted",
): Promise<void> {
  const observation = await observeRunLock(runDir);
  switch (observation.status) {
    case "missing":
      return;
    case "observed":
      if (observation.owner === "dead") {
        return;
      }
      if (observation.owner === "live") {
        throw new Error(`Run ${runId} is held by a live process and cannot be ${action}.`);
      }
      throw new Error(`Run ${runId} has an unassessable lock owner and cannot be ${action}.`);
    case "malformed":
      throw new Error(`Run ${runId} has a malformed run.lock and cannot be ${action}.`);
    case "unreadable":
      throw new Error(`Run ${runId} has an unreadable run.lock and cannot be ${action}.`);
  }
}
