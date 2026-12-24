import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isNodeError, isPlainObject } from "../../../json/json.js";

export const CANCELLATION_MARKER_FILE = "cancel.json";

export interface CancellationMarker {
  readonly requestedAt?: string;
  readonly reason?: string;
  readonly source?: string;
}

export class WorkflowCancellationError extends Error {
  readonly cancellation: CancellationMarker;

  constructor(cancellation: CancellationMarker = {}) {
    super("Workflow cancellation requested.");
    this.name = "WorkflowCancellationError";
    this.cancellation = cancellation;
  }
}

export function cancellationMarkerPath(runDir: string): string {
  return join(runDir, CANCELLATION_MARKER_FILE);
}

export async function readCancellationMarker(
  runDir: string,
): Promise<CancellationMarker | undefined> {
  let contents: string;
  try {
    contents = await readFile(cancellationMarkerPath(runDir), "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }

  try {
    return normalizeCancellationMarker(JSON.parse(contents));
  } catch {
    return {};
  }
}

export async function writeCancellationMarker(options: {
  readonly runDir: string;
  readonly reason?: string;
  readonly source?: string;
  readonly requestedAt?: Date;
}): Promise<{ readonly marker: CancellationMarker; readonly alreadyExisted: boolean }> {
  const marker: CancellationMarker = {
    requestedAt: (options.requestedAt ?? new Date()).toISOString(),
    ...(options.reason === undefined ? {} : { reason: options.reason }),
    ...(options.source === undefined ? {} : { source: options.source }),
  };
  const path = cancellationMarkerPath(options.runDir);

  try {
    await mkdir(options.runDir, { recursive: true });
    await writeFile(path, `${JSON.stringify(marker, null, 2)}\n`, { flag: "wx" });
    return { marker, alreadyExisted: false };
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return { marker: (await readCancellationMarker(options.runDir)) ?? {}, alreadyExisted: true };
    }
    throw error;
  }
}

/**
 * Remove a pending cancellation marker. Returns true when a marker existed and
 * was removed, false when there was nothing to clear. Consuming the marker is
 * what lets a cancelled run be continued again instead of staying bricked.
 */
export async function clearCancellationMarker(runDir: string): Promise<boolean> {
  try {
    await unlink(cancellationMarkerPath(runDir));
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function cancellationPayload(cancellation: CancellationMarker): Record<string, unknown> {
  return {
    ...(cancellation.requestedAt === undefined ? {} : { requestedAt: cancellation.requestedAt }),
    ...(cancellation.reason === undefined ? {} : { reason: cancellation.reason }),
    ...(cancellation.source === undefined ? {} : { source: cancellation.source }),
  };
}

export function isWorkflowCancellationError(error: unknown): error is WorkflowCancellationError {
  return error instanceof WorkflowCancellationError;
}

/**
 * Derives the scheduler's terminal cancellation marker from the actual terminal
 * continuation result/kind and its owning branch. Existing payload fields only:
 * no parallel_policy-specific reason is hardcoded.
 */
export function derivedCancellationMarker(input: {
  readonly status: string;
  readonly terminalKind?: string;
  readonly terminalBranchId?: string;
  readonly requestedAt: string;
}): CancellationMarker {
  const reason =
    input.status === "cancelled"
      ? "workflow_cancelled"
      : input.status === "absoluteSuccess" || input.terminalKind === "absoluteDone"
        ? "absolute_done"
        : input.status === "absoluteFailure" || input.terminalKind === "absoluteFail"
          ? "absolute_fail"
          : "branch_failure";
  return {
    requestedAt: input.requestedAt,
    reason,
    ...(input.terminalBranchId === undefined ? {} : { source: `branch:${input.terminalBranchId}` }),
  };
}

/** Whether a possibly-undefined AbortSignal has aborted. */
export function isAbortSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** The cancellation marker for an aborted signal, or undefined when not aborted. */
export function abortedSignalMarker(
  signal: AbortSignal | undefined,
): CancellationMarker | undefined {
  return signal?.aborted === true ? cancellationMarkerFromSignal(signal) : undefined;
}

/** The normalized cancellation error for an aborted signal, when aborted. */
export function abortedSignalCancellation(
  signal: AbortSignal | undefined,
): WorkflowCancellationError | undefined {
  return signal?.aborted === true ? workflowCancellationFromSignal(signal) : undefined;
}

/** The cancellation marker carried by an aborted execution signal, if any. */
export function cancellationMarkerFromSignal(signal: AbortSignal): CancellationMarker {
  const reason = signal.reason;
  if (reason instanceof WorkflowCancellationError) {
    return reason.cancellation;
  }
  return { requestedAt: new Date().toISOString(), reason: "workflow_cancelled" };
}

/** Normalizes an aborted execution signal into the one cancellation error. */
export function workflowCancellationFromSignal(signal: AbortSignal): WorkflowCancellationError {
  const reason = signal.reason;
  if (reason instanceof WorkflowCancellationError) {
    return reason;
  }
  return new WorkflowCancellationError(cancellationMarkerFromSignal(signal));
}

/** True when the aborted signal carries the workflow-cancellation cause (not timeout). */
export function isWorkflowCancellationSignal(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason instanceof WorkflowCancellationError;
}

/** Normalizes an error or workflow-cancellation signal into the cancellation error. */
export function workflowCancellationErrorFrom(
  error: unknown,
  signal: AbortSignal | undefined,
): WorkflowCancellationError | undefined {
  if (error instanceof WorkflowCancellationError) {
    return error;
  }
  if (isWorkflowCancellationSignal(signal)) {
    return workflowCancellationFromSignal(signal as AbortSignal);
  }
  return undefined;
}

/** Throws the normalized cancellation error when the signal is already aborted. */
export function throwIfSignalAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw workflowCancellationFromSignal(signal);
  }
}

export function throwIfCancellationRequested(cancellation: CancellationMarker | undefined): void {
  if (cancellation !== undefined) {
    throw new WorkflowCancellationError(cancellation);
  }
}

function normalizeCancellationMarker(value: unknown): CancellationMarker {
  if (!isPlainObject(value)) {
    return {};
  }

  return {
    ...(typeof value.requestedAt === "string" ? { requestedAt: value.requestedAt } : {}),
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
    ...(typeof value.source === "string" ? { source: value.source } : {}),
  };
}
