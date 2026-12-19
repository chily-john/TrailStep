import { TrailStepFailureError } from "../../../../../contracts/failures/failures.js";

/**
 * Working-agent failures that are safe (and worthwhile) to retry with backoff
 * instead of burning the remaining agent targets:
 *
 * - Process-level deaths: the child exited with an NTSTATUS code (the Windows
 *   `0xC0000000+` family, e.g. `0xC0000142` `STATUS_DLL_INIT_FAILED` /
 *   `3221225794`), meaning the process died abnormally and produced no valid
 *   output.
 * - Resource-exhausted spawn errors: the child could not be created at all
 *   (`EAGAIN`, `EMFILE`, `ENFILE`, `ENOMEM`), which is transient by nature.
 * - Provider rate limits (HTTP 429): the provider answered, but with a
 *   temporary quota error rather than step output. These retry the same
 *   target after a backoff; the fan-out width is never reduced.
 *
 * Everything else (the agent ran and failed, timeouts, provider misconfig) is
 * a real failure and must surface immediately.
 */

const NTSTATUS_RANGE_START = 0xc000_0000;
const NTSTATUS_RANGE_END = 0xffff_ffff;
const RESOURCE_SPAWN_ERROR_PATTERN = /\b(EAGAIN|EMFILE|ENFILE|ENOMEM)\b/;

export function isTransientSpawnExitCode(exitCode: number): boolean {
  return (
    Number.isInteger(exitCode) && exitCode >= NTSTATUS_RANGE_START && exitCode <= NTSTATUS_RANGE_END
  );
}

export function isTransientSpawnErrorCode(errorCode: unknown): boolean {
  return typeof errorCode === "string" && RESOURCE_SPAWN_ERROR_PATTERN.test(errorCode);
}

/**
 * Extracts the OS errno code (`EAGAIN`, `EMFILE`, `ENOENT`, ...) from a spawn
 * failure so producers can record it on `agent_provider_spawn_error` details
 * and the retry classifier can see the real error instead of a dropped code.
 */
export function spawnErrorCodeFromError(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

/**
 * Creates the cancellation-shaped error surfaced when the caller aborts a
 * working-agent attempt (for example during retry backoff). The `AbortError`
 * name keeps the rejection recognized as abort-like by the completion
 * reporter instead of being surfaced as an unexpected exhausted failure.
 */
export function workingAgentAbortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/** Whether a thrown working-agent failure is transient at the provider level. */
function isTransientProviderFailure(error: unknown): boolean {
  if (!(error instanceof TrailStepFailureError)) {
    return false;
  }

  const failure = error.failure;
  if (failure.code === "agent_provider_failed") {
    return (
      isRateLimitedFailure(failure) ||
      isTransientSpawnExitCode(exitCodeFromDetails(failure.details))
    );
  }
  if (failure.code === "agent_provider_spawn_error") {
    return isTransientSpawnErrorCode(spawnErrorCodeFromDetails(failure.details));
  }
  return false;
}

/**
 * Whether a thrown working-agent failure is a transient spawn failure that
 * the outer target loop may retry. Format-phase failures are deliberately
 * excluded: Phase 1 already completed in the pinned session, so a format
 * failure retries Phase 2 in-session and must never re-run the work phase.
 */
export function isTransientWorkingAgentFailure(error: unknown): boolean {
  if (!(error instanceof TrailStepFailureError)) {
    return false;
  }
  if (readStringField(error.failure.details, "phase") === "format") {
    return false;
  }
  return isTransientProviderFailure(error);
}

/** Whether a format-phase failure is transient and retryable within Phase 2. */
export function isTransientFormatPhaseFailure(error: unknown): boolean {
  if (!(error instanceof TrailStepFailureError)) {
    return false;
  }
  if (readStringField(error.failure.details, "phase") !== "format") {
    return false;
  }
  return isTransientProviderFailure(error);
}

export function exitCodeFromDetails(details: unknown): number {
  return readNumberField(details, "exitCode") ?? -1;
}

export function stderrTailFromDetails(details: unknown): string | undefined {
  return readStringField(details, "stderrTail");
}

function spawnErrorCodeFromDetails(details: unknown): unknown {
  return readStringField(details, "spawnErrorCode");
}

/** A provider rate limit is transient by nature: pause, then retry the target. */
function isRateLimitedFailure(failure: { readonly details?: unknown }): boolean {
  return readRecord(failure.details)?.rateLimited === true;
}

function readRecord(details: unknown): Record<string, unknown> | undefined {
  return typeof details === "object" && details !== null
    ? (details as Record<string, unknown>)
    : undefined;
}

function readNumberField(details: unknown, field: string): number | undefined {
  const value = readRecord(details)?.[field];
  return typeof value === "number" ? value : undefined;
}

function readStringField(details: unknown, field: string): string | undefined {
  const value = readRecord(details)?.[field];
  return typeof value === "string" ? value : undefined;
}
