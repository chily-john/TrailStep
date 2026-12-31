import { setTimeout as delay } from "node:timers/promises";

import {
  listCurrentPendingWaits,
  persistWaitAnswer,
  readEventsForRun,
  readWaitQuestion,
  readWaitRequest,
  resolveWaitAnswerTarget,
  type WaitAnswerPersistence,
  type WaitRequestArtifact,
  waitEventBranchId,
} from "@trailstep/core";

/** Options for bounded predicate polling. */
export interface WaitForOptions {
  /** Maximum time to keep polling; defaults to 5000 ms. */
  readonly timeoutMs?: number;
  /** Delay between predicate calls; defaults to 25 ms. */
  readonly intervalMs?: number;
  /** Short description included in timeout errors. */
  readonly label?: string;
  /**
   * Classify thrown predicate errors. Returning false makes the error escape
   * immediately instead of retrying until the timeout; omitted means every
   * error is retried.
   */
  readonly isRetryable?: (error: unknown) => boolean;
}

function isTruthy<T>(value: T | undefined | null | false): value is T {
  return value !== undefined && value !== null && value !== false;
}

/**
 * Poll `predicate` until it returns a truthy value or the bounded timeout
 * expires. Predicate errors are retried until the timeout so file/artifact
 * races are tolerated, unless `isRetryable` rejects the error; the last
 * retried error is attached as the timeout cause.
 */
export async function waitFor<T>(
  predicate: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  options: WaitForOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = Math.max(1, options.intervalMs ?? 25);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let lastError: unknown;

  for (;;) {
    try {
      const value = await predicate();
      if (isTruthy(value)) {
        return value;
      }
    } catch (error) {
      if (options.isRetryable !== undefined && !options.isRetryable(error)) {
        throw error;
      }
      lastError = error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const suffix = options.label === undefined ? "" : ` while waiting for ${options.label}`;
      throw new Error(`Timed out after ${timeoutMs}ms${suffix}`, {
        ...(lastError === undefined ? {} : { cause: lastError }),
      });
    }
    await delay(Math.min(intervalMs, Math.max(1, remaining)));
  }
}

/** Options selecting a pending wait in a run directory. */
export interface ReadPendingWaitOptions {
  readonly runDir: string;
  /** Wait id to select; when omitted the single pending wait is used. */
  readonly waitId?: string;
  /** Parallel-branch id used to disambiguate same-id waits. */
  readonly branchId?: string;
  /** Total poll budget in milliseconds; defaults to 10_000 ms. */
  readonly timeoutMs?: number;
  /** Poll interval in milliseconds; defaults to 25 ms. */
  readonly pollIntervalMs?: number;
}

/** One resolved pending wait plus its schema-bearing request artifact. */
export interface PendingWait {
  readonly runDir: string;
  readonly waitId: string;
  readonly branchId: string;
  readonly answerFile: string;
  readonly requestFile?: string;
  readonly kind: WaitRequestArtifact["kind"];
  readonly question?: string;
  readonly request?: WaitRequestArtifact;
}

/** Answer options for {@link answerPendingWait}. */
export interface AnswerPendingWaitOptions extends ReadPendingWaitOptions {
  readonly answer: unknown;
}

/** Persisted answer plus the wait it answered. */
export interface AnsweredPendingWait extends PendingWait {
  readonly answer: unknown;
  readonly persisted: Extract<WaitAnswerPersistence, { readonly status: "persisted" }>;
}

/** Raised when a wait is ambiguous, invalid, or its answer fails schema validation. */
export class WaitAnswerError extends Error {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.name = "WaitAnswerError";
    this.reason = reason;
  }
}

async function readPendingWaitOnce(
  options: ReadPendingWaitOptions,
): Promise<PendingWait | undefined> {
  const events = await readEventsForRun(options.runDir);
  let selectedWaitId = options.waitId;
  const selectedBranchId = options.branchId;

  if (selectedWaitId === undefined) {
    const candidates = listCurrentPendingWaits(events).filter(
      (event) => selectedBranchId === undefined || waitEventBranchId(event) === selectedBranchId,
    );
    if (candidates.length === 0) {
      return undefined;
    }
    if (candidates.length > 1) {
      const description = candidates
        .map((event) => {
          const waitId = String(event.payload.waitId ?? "<missing>");
          return `${waitId}@${waitEventBranchId(event)}`;
        })
        .join(", ");
      throw new WaitAnswerError(
        "ambiguous",
        `Multiple pending waits found (${description}); pass waitId and/or branchId to disambiguate.`,
      );
    }
    const candidate = candidates[0];
    if (candidate === undefined || typeof candidate.payload.waitId !== "string") {
      return undefined;
    }
    selectedWaitId = candidate.payload.waitId;
  }

  const target = resolveWaitAnswerTarget({
    events,
    waitId: selectedWaitId,
    ...(selectedBranchId === undefined ? {} : { branchId: selectedBranchId }),
  });

  if (target.status === "not-found") {
    return undefined;
  }
  if (target.status === "ambiguous") {
    throw new WaitAnswerError(
      "ambiguous",
      `Wait ${target.waitId} is pending on ${target.count} branches (${target.branchIds.join(", ")}); pass branchId.`,
    );
  }
  if (target.status === "legacy-cancel-ambiguous") {
    throw new WaitAnswerError(
      "legacy-cancel-ambiguous",
      `Wait ${target.waitId} has a legacy cancellation ambiguity on branches (${target.branchIds.join(", ")}).`,
    );
  }
  if (target.status === "no-answer-artifact") {
    throw new WaitAnswerError(
      "no-answer-artifact",
      `Wait ${target.waitId} on branch ${target.branchId} has no answer artifact.`,
    );
  }

  let request: WaitRequestArtifact | undefined;
  if (target.requestFile !== undefined) {
    const read = await readWaitRequest({ runDir: options.runDir, requestFile: target.requestFile });
    if (read.status === "missing") {
      return undefined;
    }
    if (read.status === "invalid") {
      throw new WaitAnswerError("invalid-request", read.message);
    }
    request = read.request;
  }

  const kind = request?.kind ?? "input";

  return {
    runDir: options.runDir,
    waitId: target.waitId,
    branchId: target.branchId,
    answerFile: target.answerFile,
    ...(target.requestFile === undefined ? {} : { requestFile: target.requestFile }),
    kind,
    ...(readWaitQuestion(target.wait) === undefined
      ? {}
      : { question: readWaitQuestion(target.wait) as string }),
    ...(request === undefined ? {} : { request }),
  };
}

/**
 * Wait for a pending wait in a run directory and return its schema-bearing
 * request. Selects the single current pending wait when `waitId` is omitted;
 * `branchId` disambiguates parallel branch waits.
 */
export async function readPendingWait(options: ReadPendingWaitOptions): Promise<PendingWait> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  return await waitFor(() => readPendingWaitOnce(options), {
    timeoutMs,
    ...(options.pollIntervalMs === undefined ? {} : { intervalMs: options.pollIntervalMs }),
    label: `pending wait in ${options.runDir}`,
    // Domain errors (ambiguous/legacy-cancel/no-answer-artifact/invalid-request)
    // are permanent for this read: retry only transient missing-file races.
    isRetryable: (error) => !(error instanceof WaitAnswerError),
  });
}

/**
 * Answer a pending wait using core's schema-validated answer persistence.
 * Invalid answers are rejected before any write and surface as
 * {@link WaitAnswerError} with reason `invalid-answer`.
 */
export async function answerPendingWait(
  options: AnswerPendingWaitOptions,
): Promise<AnsweredPendingWait> {
  const pending = await readPendingWait(options);
  const result = await persistWaitAnswer({
    runDir: options.runDir,
    answerFile: pending.answerFile,
    ...(pending.requestFile === undefined ? {} : { requestFile: pending.requestFile }),
    answer: options.answer,
  });
  if (result.status !== "persisted") {
    throw new WaitAnswerError(result.reason, result.message);
  }
  return {
    ...pending,
    answer: options.answer,
    persisted: result,
  };
}
