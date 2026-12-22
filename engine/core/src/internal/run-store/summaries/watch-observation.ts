import { stat } from "node:fs/promises";

import type { Event } from "../../../contracts/events/events.types.js";
import type { EvidenceExecutionState } from "../../../contracts/evidence/evidence.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import { isPlainObject } from "../../../json/json.js";
import {
  type RunEventsReadState,
  readRunEvents,
  readRunEventsSince,
} from "../artifacts/artifacts.js";
import {
  type PublicWatchRunState,
  type RunStateClassification,
  toPublicWatchRunState,
} from "./classify-run-state.js";

/** Why a crashed run is dead, keeping canonical `unknown` distinct from `stale`. */
export type WatchCrashCode = "no-live-process" | "unknown-run-state";

export interface WatchCrash {
  readonly reason: string;
  readonly code: WatchCrashCode;
  /** Lock owner pid when a readable `run.lock` exists. */
  readonly ownerPid?: number;
  /**
   * Whether the lock owner pid was alive at classification time. This is a
   * point-in-time probe, so pid reuse can misreport a stale owner as alive.
   */
  readonly ownerAlive?: boolean;
}

export type WatchStopWaitFor = "attention" | "terminal";

export interface ResolveWatchStopOptions {
  readonly waitFor?: WatchStopWaitFor;
}

export interface WatchStopDecision {
  readonly state: PublicWatchRunState;
  readonly canonicalState: EvidenceExecutionState;
  readonly shouldStop: boolean;
  readonly crash?: WatchCrash;
  readonly terminalFailure?: Failure;
}

const crashReason = "no terminal event and no live lock";
const unknownRunStateReason = "run state is unknown";

/**
 * Shared watch observation reasoning on top of the canonical classifier:
 * stop semantics, crash projection, terminal failure extraction, and the
 * trail-tolerance helpers. CLI watch and MCP watch format these results; they
 * must not re-derive the rules locally.
 */
export function resolveWatchStop(
  classification: RunStateClassification,
  options: ResolveWatchStopOptions = {},
): WatchStopDecision {
  const state = toPublicWatchRunState(classification);
  const crash = state === "crashed" ? describeWatchCrash(classification) : undefined;
  const terminalFailure =
    state === "terminal" ? extractWatchTerminalFailure(classification.terminalEvent) : undefined;
  const waitFor = options.waitFor ?? "attention";
  const shouldStop =
    state === "terminal" || state === "crashed"
      ? true
      : state === "waiting"
        ? waitFor === "attention"
        : false;

  return {
    state,
    canonicalState: classification.state,
    shouldStop,
    ...(crash === undefined ? {} : { crash }),
    ...(terminalFailure === undefined ? {} : { terminalFailure }),
  };
}

/** Keep canonical unknown/stale distinguishable in the crash payload. */
export function describeWatchCrash(classification: RunStateClassification): WatchCrash {
  const reason = joinedWatchDiagnosticReason(classification);
  const reasonOrFallback =
    reason ?? (classification.state === "unknown" ? unknownRunStateReason : crashReason);
  return {
    reason: reasonOrFallback,
    code: classification.state === "unknown" ? "unknown-run-state" : "no-live-process",
    ...(classification.ownerPid === undefined
      ? {}
      : { ownerPid: classification.ownerPid, ownerAlive: classification.ownerAlive }),
  };
}

/** Join every diagnostic message so the state reason and pending cancellation stay visible. */
function joinedWatchDiagnosticReason(classification: RunStateClassification): string | undefined {
  const messages = classification.diagnostics
    .map((diagnostic) => diagnostic.message)
    .filter((message): message is string => message !== undefined && message.length > 0);
  const joined = [...new Set(messages)].join(" ");
  return joined.length > 0 ? joined : undefined;
}

/**
 * Extract the terminal failure an agent must react to. A failed event always
 * reports something (falling back to the top-level message); a cancelled event
 * carries a failure only when the runtime supplied one.
 */
export function extractWatchTerminalFailure(event: Event | undefined): Failure | undefined {
  if (event === undefined || event.type === "workflow.completed") {
    return undefined;
  }
  const payloadFailure = isPlainObject(event.payload.failure) ? event.payload.failure : undefined;
  if (event.type === "workflow.cancelled" && payloadFailure === undefined) {
    return undefined;
  }

  const topLevelMessage = readNonEmptyString(event.payload.message);
  const code = payloadFailure === undefined ? undefined : readNonEmptyString(payloadFailure.code);
  const message =
    payloadFailure === undefined
      ? topLevelMessage
      : (readNonEmptyString(payloadFailure.message) ?? topLevelMessage);
  const isFailure = event.type === "workflow.failed";

  return {
    code: code ?? (isFailure ? "workflow_failed" : "workflow_cancelled"),
    message: message ?? (isFailure ? "workflow failed" : "workflow cancelled"),
    ...(payloadFailure?.details === undefined ? {} : { details: payloadFailure.details }),
  };
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export interface ReadWatchRunEventsSinceOptions {
  readonly runDir: string;
  readonly eventsFile: string;
  readonly cursor: number;
  readonly report?: (message: string) => void;
  /** Builds the caller-specific missing-run error when the run directory vanished. */
  readonly missingRunError: () => Error;
}

/**
 * Read events since the cursor, treating a not-yet-created trail as empty. A
 * run is published before its first event is appended, so a watch that starts
 * in that window must return its entry snapshot instead of failing. The same
 * `ENOENT` also happens when the run directory is deleted mid-watch; stat the
 * directory so a vanished run is reported instead of looking alive.
 */
export async function readWatchRunEventsSince(
  options: ReadWatchRunEventsSinceOptions,
): Promise<RunEventsReadState> {
  const { runDir, eventsFile, cursor, report, missingRunError } = options;
  try {
    return await readRunEventsSince(eventsFile, cursor, report === undefined ? {} : { report });
  } catch (error) {
    if (!isNodeErrorCode(error, "ENOENT")) {
      throw error;
    }

    try {
      await stat(runDir);
    } catch (statError) {
      if (isNodeErrorCode(statError, "ENOENT")) {
        throw missingRunError();
      }
      throw statError;
    }

    return { text: "", offset: cursor, entries: [] };
  }
}

function isNodeErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}

/** Full trail read for watch, tolerating a trail that vanished or cannot be read. */
export async function readWatchRunTrail(runDir: string): Promise<readonly Event[]> {
  try {
    return await readRunEvents(runDir);
  } catch {
    return [];
  }
}
