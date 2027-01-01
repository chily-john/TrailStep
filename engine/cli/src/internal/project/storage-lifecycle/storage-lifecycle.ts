import {
  acquireStorageLifecycleLock,
  applyStorageLifecycle,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  resolveStorageLifecyclePolicy,
  type StorageLifecycleApplyResult,
  type StorageLifecycleCleanerRunResult,
  type StorageLifecycleCleanerSummary,
  type StorageLifecycleEntry,
  type StorageLifecycleLockHandle,
  type StorageLifecycleState,
  trailstepRunsRootPath,
  writeStorageLifecycleState,
} from "@trailstep/core";
import { loadTrailStepConfig } from "../config/config.js";
import { createCliStorageLifecycleCleanerInvoker } from "./cleaners/cleaners.js";

export type StorageLifecycleWarningWriter = (line: string) => void;

export type { StorageLifecycleLockHandle };

export interface StorageLifecycleLockOptions {
  readonly projectRoot: string;
  readonly now?: Date;
  readonly pid?: number;
  readonly nonce?: () => string;
  readonly pidIsAlive?: (pid: number) => boolean;
}

export interface StorageLifecycleStateInput {
  readonly lastRunAt: string;
  readonly lastEntry?: StorageLifecycleEntry;
  readonly lastOutcome: string;
  readonly failures: number;
  readonly cleaners?: Readonly<Record<string, StorageLifecycleCleanerSummary>>;
}

/** Builds the bounded per-ref cleaner state map from one sweep's results. */
export function summarizeStorageLifecycleCleaners(
  results: readonly StorageLifecycleCleanerRunResult[] | undefined,
  options: { readonly lastRunAt: string; readonly lastEntry?: StorageLifecycleEntry },
): Readonly<Record<string, StorageLifecycleCleanerSummary>> | undefined {
  if (results === undefined || results.length === 0) {
    return undefined;
  }
  const summaries: Record<string, StorageLifecycleCleanerSummary> = {};
  for (const result of results) {
    summaries[result.ref] = {
      outcome: result.outcome,
      actions: result.actions.length,
      skipped: result.skipped.length,
      failures: result.failures.length,
      warnings: result.warnings.length,
      lastRunAt: options.lastRunAt,
      ...(options.lastEntry === undefined ? {} : { lastEntry: options.lastEntry }),
    };
  }
  return summaries;
}

/** Aggregate failure count across built-in actions and every cleaner result. */
export function countStorageLifecycleFailures(
  result: Pick<StorageLifecycleApplyResult, "failures" | "cleaners">,
): number {
  return (
    result.failures.length +
    (result.cleaners ?? []).reduce((total, cleaner) => total + cleaner.failures.length, 0)
  );
}

/**
 * Non-blocking exclusive acquisition of the machine-local lifecycle lock.
 * The core owner implements atomic link publication, ownership-checked
 * replacement/release, a 24h live-pid stale fallback and a short malformed
 * grace; contention returns undefined so a concurrent trigger skips.
 */
export async function tryAcquireStorageLifecycleLock(
  options: StorageLifecycleLockOptions,
): Promise<StorageLifecycleLockHandle | undefined> {
  return acquireStorageLifecycleLock(options.projectRoot, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.pid === undefined ? {} : { pid: options.pid }),
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
    ...(options.pidIsAlive === undefined ? {} : { pidIsAlive: options.pidIsAlive }),
  });
}

export async function releaseStorageLifecycleLockHandle(
  handle: StorageLifecycleLockHandle,
): Promise<void> {
  try {
    await releaseStorageLifecycleLock(handle.projectRoot, handle.nonce);
  } catch {
    // Release is best-effort; the stale-lock path recovers an orphan later.
  }
}

export async function recordStorageLifecycleOutcome(
  projectRoot: string,
  input: StorageLifecycleStateInput,
): Promise<boolean> {
  const state: StorageLifecycleState = {
    schemaVersion: 1,
    lastRunAt: input.lastRunAt,
    ...(input.lastEntry === undefined ? {} : { lastEntry: input.lastEntry }),
    lastOutcome: input.lastOutcome,
    failures: input.failures,
    ...(input.cleaners === undefined ? {} : { cleaners: input.cleaners }),
  };
  try {
    await writeStorageLifecycleState(projectRoot, state);
    return true;
  } catch {
    return false;
  }
}

export interface RunStorageLifecycleIfDueOptions {
  readonly projectRoot: string;
  readonly entry: StorageLifecycleEntry;
  readonly runsRoot?: string;
  readonly homeDir?: string;
  readonly warn?: StorageLifecycleWarningWriter;
  readonly now?: Date;
  readonly pid?: number;
  readonly nonce?: () => string;
  readonly pidIsAlive?: (pid: number) => boolean;
}

export interface StorageLifecycleTriggerResult {
  readonly status: "skipped-disabled" | "skipped-entry" | "throttled" | "locked" | "ran" | "failed";
  readonly applyResult?: StorageLifecycleApplyResult;
  readonly error?: string;
}

/**
 * Automatic lifecycle entrypoint shared by run, open, and runs.
 *
 * Loads merged config (built-in defaults when absent), honors enabled/runOn/
 * throttle, takes the non-blocking lock, and delegates planning/applying to
 * the same core apply call as explicit `trailstep storage gc`. Every failure
 * is reported through `warn` and never escapes to fail the command.
 */
export async function runStorageLifecycleIfDue(
  options: RunStorageLifecycleIfDueOptions,
): Promise<StorageLifecycleTriggerResult> {
  const warn = options.warn ?? (() => undefined);
  const now = options.now ?? new Date();
  let policy: ReturnType<typeof resolveStorageLifecyclePolicy>;
  try {
    const config = await loadTrailStepConfig(options.projectRoot, {
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    });
    policy = resolveStorageLifecyclePolicy(config?.storage?.lifecycle);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`trailstep: skipped automatic storage lifecycle: ${message}`);
    return { status: "failed", error: message };
  }
  if (policy.enabled === false) {
    return { status: "skipped-disabled" };
  }
  if (policy.runOnEntries !== undefined && !policy.runOnEntries.includes(options.entry)) {
    return { status: "skipped-entry" };
  }
  if (await isStorageLifecycleThrottled(options.projectRoot, policy, now)) {
    return { status: "throttled" };
  }

  let lock: StorageLifecycleLockHandle | undefined;
  try {
    lock = await tryAcquireStorageLifecycleLock({
      projectRoot: options.projectRoot,
      now,
      ...(options.pid === undefined ? {} : { pid: options.pid }),
      ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
      ...(options.pidIsAlive === undefined ? {} : { pidIsAlive: options.pidIsAlive }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`trailstep: could not acquire storage lifecycle lock: ${message}`);
    return { status: "failed", error: message };
  }
  if (lock === undefined) {
    return { status: "locked" };
  }

  try {
    // A concurrent winner can finish and record throttle state while this
    // trigger was contending for the lock; re-check under the lock so a
    // sequential re-acquisition does not sweep twice inside one throttle window.
    if (await isStorageLifecycleThrottled(options.projectRoot, policy, now)) {
      return { status: "throttled" };
    }
    let applyResult: StorageLifecycleApplyResult;
    try {
      applyResult = await applyStorageLifecycle({
        cwd: options.projectRoot,
        runsRoot: options.runsRoot ?? trailstepRunsRootPath(options.projectRoot),
        policy,
        now,
        cleanerInvoker: createCliStorageLifecycleCleanerInvoker(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warn(`trailstep: automatic storage lifecycle failed: ${message}`);
      await recordFailureState(options, warn, now, 1, "error");
      return { status: "failed", error: message };
    }
    for (const warning of applyResult.warnings) {
      warn(`trailstep: automatic storage lifecycle: ${warning}`);
    }
    for (const failure of applyResult.failures) {
      warn(
        `trailstep: automatic storage lifecycle ${failure.action} ${failure.target} failed: ${failure.message}`,
      );
    }
    for (const cleaner of applyResult.cleaners ?? []) {
      for (const failure of cleaner.failures) {
        warn(
          `trailstep: automatic storage lifecycle cleaner ${cleaner.ref} ${failure.target} failed: ${failure.message}`,
        );
      }
    }
    const failures = countStorageLifecycleFailures(applyResult);
    const cleaners = summarizeStorageLifecycleCleaners(applyResult.cleaners, {
      lastRunAt: now.toISOString(),
      lastEntry: options.entry,
    });
    const recorded = await recordStorageLifecycleOutcome(options.projectRoot, {
      lastRunAt: now.toISOString(),
      lastEntry: options.entry,
      lastOutcome: failures > 0 ? "completed-with-failures" : "applied",
      failures,
      ...(cleaners === undefined ? {} : { cleaners }),
    });
    if (!recorded) {
      warn("trailstep: could not record storage lifecycle state.");
    }
    return { status: "ran", applyResult };
  } finally {
    await releaseStorageLifecycleLockHandle(lock);
  }
}

async function isStorageLifecycleThrottled(
  projectRoot: string,
  policy: ReturnType<typeof resolveStorageLifecyclePolicy>,
  now: Date,
): Promise<boolean> {
  const previous = await readStorageLifecycleState(projectRoot);
  if (previous === undefined || policy.throttleMs === false || policy.throttleMs === undefined) {
    return false;
  }
  const lastRunMs = Date.parse(previous.lastRunAt);
  return Number.isFinite(lastRunMs) && now.getTime() - lastRunMs < policy.throttleMs;
}

async function recordFailureState(
  options: RunStorageLifecycleIfDueOptions,
  warn: StorageLifecycleWarningWriter,
  now: Date,
  failures: number,
  outcome: string,
): Promise<void> {
  const recorded = await recordStorageLifecycleOutcome(options.projectRoot, {
    lastRunAt: now.toISOString(),
    lastEntry: options.entry,
    lastOutcome: outcome,
    failures,
  });
  if (!recorded) {
    warn("trailstep: could not record storage lifecycle state.");
  }
}
