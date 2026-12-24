import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import {
  abortedSignalCancellation,
  type CancellationMarker,
  WorkflowCancellationError,
} from "../../../../cancellation/cancellation.js";
import { reportUnexpectedFailure } from "../../../../failures/failures.js";

/**
 * After the timeout aborts the step, wait at most this long for the aborted
 * attempt to finish its own cleanup and event writes. A runner that ignores
 * the abort signal must still fail with `step_timeout` instead of hanging.
 */
const STEP_TIMEOUT_SETTLEMENT_GRACE_MS = 250;
const STEP_ABORT_SETTLEMENT_GRACE_MS = 250;

export async function runWithStepControl<T>(options: {
  readonly stepId: string;
  readonly timeoutMs?: number;
  /** Internal scheduler execution signal; aborted with a WorkflowCancellationError reason. */
  readonly executionSignal?: AbortSignal;
  readonly readCancellation: () => Promise<CancellationMarker | undefined>;
  readonly run: (signal: AbortSignal) => Promise<T>;
  /** Receives failures that would otherwise be discarded by the abort path. */
  readonly onUnexpectedError?: (error: unknown) => void;
}): Promise<T> {
  const executionSignal = options.executionSignal;
  const initialAbort = abortedSignalCancellation(executionSignal);
  if (initialAbort !== undefined) {
    throw initialAbort;
  }
  const initialCancellation = await options.readCancellation();
  const racedAbort = abortedSignalCancellation(executionSignal);
  if (racedAbort !== undefined) {
    throw racedAbort;
  }
  if (initialCancellation !== undefined) {
    throw new WorkflowCancellationError(initialCancellation);
  }

  const abortController = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let timeoutSettlementGrace: ReturnType<typeof setTimeout> | undefined;
  let abortSettlementGrace: ReturnType<typeof setTimeout> | undefined;
  let stopCancellationWatch: (() => void) | undefined;
  let executionAbortListener: (() => void) | undefined;
  let executionAborted = false;
  let timedOut = false;
  let raceSettled = false;

  const runPromise = options.run(abortController.signal);
  // The step promise is raced against cancellation/timeout. When the race is
  // already settled (cancelled or timed out), a later rejection of the step
  // promise would be discarded, so it is reported instead of dropped. Abort-like
  // rejections stay quiet through reportUnexpectedFailure.
  void runPromise.catch((error: unknown) => {
    if (!raceSettled) {
      return;
    }

    reportUnexpectedFailure({
      error,
      context: `step ${options.stepId}`,
      ...(options.onUnexpectedError === undefined ? {} : { report: options.onUnexpectedError }),
    });
  });

  const executionCancellationPromise =
    executionSignal === undefined
      ? undefined
      : new Promise<never>((_, reject) => {
          const onAbort = (): void => {
            const cancellationError = abortedSignalCancellation(executionSignal);
            if (cancellationError === undefined) {
              return;
            }
            abortController.abort(cancellationError);
            // First terminal cause wins: a timeout already settling keeps its
            // outcome even though the abort still reaches the runner.
            if (timedOut || executionAborted) {
              return;
            }
            executionAborted = true;
            let settled = false;
            const settleCancellation = (): void => {
              if (settled) {
                return;
              }
              settled = true;
              if (abortSettlementGrace !== undefined) {
                clearTimeout(abortSettlementGrace);
                abortSettlementGrace = undefined;
              }
              reject(cancellationError);
            };
            abortSettlementGrace = setTimeout(settleCancellation, STEP_ABORT_SETTLEMENT_GRACE_MS);
            void runPromise.then(settleCancellation, settleCancellation);
          };
          executionAbortListener = onAbort;
          if (executionSignal.aborted) {
            onAbort();
          } else {
            executionSignal.addEventListener("abort", onAbort, { once: true });
          }
        });

  const cancellationPromise = new Promise<never>((_, reject) => {
    stopCancellationWatch = watchCancellation(options.readCancellation, (result) => {
      if (timedOut || executionAborted) {
        return;
      }
      if ("error" in result) {
        abortController.abort();
        reject(result.error);
        return;
      }
      const cancellationError = new WorkflowCancellationError(result.cancellation);
      abortController.abort(cancellationError);
      reject(cancellationError);
    });
  });

  // Once the timeout or execution abort wins, the step promise's own
  // settlement must not win the race. It is still awaited by each terminal
  // path so the aborted attempt's cleanup finishes before the terminal outcome.
  const racedRunPromise = runPromise.then(
    (value) => (timedOut || executionAborted ? new Promise<never>(() => undefined) : value),
    (error: unknown) => {
      if (timedOut || executionAborted) {
        return new Promise<never>(() => undefined);
      }
      throw error;
    },
  );

  const raced: Array<Promise<T> | Promise<never>> = [racedRunPromise, cancellationPromise];
  if (executionCancellationPromise !== undefined) {
    raced.push(executionCancellationPromise);
  }

  if (options.timeoutMs !== undefined) {
    const timeoutMs = options.timeoutMs;
    raced.push(
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          // A cancellation observed before this timer fired already won.
          if (executionAborted) {
            return;
          }
          timedOut = true;
          abortController.abort();
          // A terminal outcome must close the event trail. Wait for the
          // aborted attempt's own catch/cleanup (which records its
          // agent.attemptFailed and awaits the disk write) before reporting
          // the timeout, so no event is appended after step.failed or
          // workflow.failed. Provider runners receive the abort signal and
          // are expected to settle promptly; a short bounded grace is the
          // last resort for anything that ignores the abort signal.
          const settleGrace = setTimeout(() => {
            reject(stepTimeoutFailure(options.stepId, timeoutMs));
          }, STEP_TIMEOUT_SETTLEMENT_GRACE_MS);
          timeoutSettlementGrace = settleGrace;
          const finishTimeout = (): void => {
            clearTimeout(settleGrace);
            if (timeoutSettlementGrace === settleGrace) {
              timeoutSettlementGrace = undefined;
            }
            reject(stepTimeoutFailure(options.stepId, timeoutMs));
          };
          void runPromise.then(finishTimeout, finishTimeout);
        }, timeoutMs);
      }),
    );
  }

  try {
    return await Promise.race(raced);
  } finally {
    raceSettled = true;
    stopCancellationWatch?.();
    if (executionSignal !== undefined && executionAbortListener !== undefined) {
      executionSignal.removeEventListener("abort", executionAbortListener);
    }
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (timeoutSettlementGrace !== undefined) {
      clearTimeout(timeoutSettlementGrace);
    }
    if (abortSettlementGrace !== undefined) {
      clearTimeout(abortSettlementGrace);
    }
  }
}

function watchCancellation(
  readCancellation: () => Promise<CancellationMarker | undefined>,
  onCancel: (
    result: { readonly cancellation: CancellationMarker } | { readonly error: unknown },
  ) => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const poll = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    try {
      const cancellation = await readCancellation();
      if (cancellation !== undefined) {
        stopped = true;
        onCancel({ cancellation });
        return;
      }
    } catch (error) {
      stopped = true;
      onCancel({ error });
      return;
    }

    timer = setTimeout(() => void poll(), 100);
  };

  timer = setTimeout(() => void poll(), 0);

  return () => {
    stopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  };
}

export function throwIfStepTimedOut(
  signal: AbortSignal | undefined,
  stepId: string,
  timeoutMs: number | undefined,
): void {
  if (signal?.aborted && timeoutMs !== undefined) {
    throw stepTimeoutFailure(stepId, timeoutMs);
  }
}

function stepTimeoutFailure(stepId: string, timeoutMs: number): TrailStepFailureError {
  return new TrailStepFailureError({
    code: "step_timeout",
    message: `Step ${stepId} timed out after ${timeoutMs}ms.`,
    details: { stepId, timeoutMs },
  });
}
