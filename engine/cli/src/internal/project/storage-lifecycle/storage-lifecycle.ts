import { randomUUID } from "node:crypto";

import {
  applyStorageLifecycle,
  isPidAlive,
  readStorageLifecycleLock,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  resolveStorageLifecyclePolicy,
  type StorageLifecycleApplyResult,
  type StorageLifecycleEntry,
  type StorageLifecycleState,
  trailstepRunsRootPath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "@trailstep/core";
import { loadTrailStepConfig } from "../config/config.js";

export type StorageLifecycleWarningWriter = (line: string) => void;

export interface StorageLifecycleLockHandle {
  readonly projectRoot: string;
  readonly nonce: string;
}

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
}

/**
 * Non-blocking exclusive acquisition of the machine-local lifecycle lock.
 * A live pid keeps the lock; a dead pid, malformed lock, or unreadable lock
 * is stale and reclaimed with bounded retry. Contention returns undefined so
 * a concurrent trigger skips without blocking.
 */
export async function tryAcquireStorageLifecycleLock(
  options: StorageLifecycleLockOptions,
): Promise<StorageLifecycleLockHandle | undefined> {
  const now = options.now ?? new Date();
  const pid = options.pid ?? process.pid;
  const pidIsAlive = options.pidIsAlive ?? isPidAlive;
  const nonce = options.nonce?.() ?? randomUUID();
  const owner = { pid, startedAt: now.toISOString(), nonce };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await writeStorageLifecycleLock(options.projectRoot, owner)) {
      return { projectRoot: options.projectRoot, nonce };
    }
    const existing = await readStorageLifecycleLock(options.projectRoot);
    if (existing !== undefined && pidIsAlive(existing.pid)) {
      return undefined;
    }
    // Stale (dead owner) or malformed/unreadable lock: remove and retry.
    await releaseStorageLifecycleLock(options.projectRoot).catch(() => undefined);
  }
  return undefined;
}

export async function releaseStorageLifecycleLockHandle(
  handle: StorageLifecycleLockHandle,
): Promise<void> {
  try {
    const current = await readStorageLifecycleLock(handle.projectRoot);
    if (current?.nonce === handle.nonce) {
      await releaseStorageLifecycleLock(handle.projectRoot);
    }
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
  const previous = await readStorageLifecycleState(options.projectRoot);
  if (previous !== undefined && policy.throttleMs !== false && policy.throttleMs !== undefined) {
    const lastRunMs = Date.parse(previous.lastRunAt);
    if (Number.isFinite(lastRunMs) && now.getTime() - lastRunMs < policy.throttleMs) {
      return { status: "throttled" };
    }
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
    let applyResult: StorageLifecycleApplyResult;
    try {
      applyResult = await applyStorageLifecycle({
        cwd: options.projectRoot,
        runsRoot: options.runsRoot ?? trailstepRunsRootPath(options.projectRoot),
        policy,
        now,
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
    const recorded = await recordStorageLifecycleOutcome(options.projectRoot, {
      lastRunAt: now.toISOString(),
      lastEntry: options.entry,
      lastOutcome: applyResult.failures.length > 0 ? "completed-with-failures" : "applied",
      failures: applyResult.failures.length,
    });
    if (!recorded) {
      warn("trailstep: could not record storage lifecycle state.");
    }
    return { status: "ran", applyResult };
  } finally {
    await releaseStorageLifecycleLockHandle(lock);
  }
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
