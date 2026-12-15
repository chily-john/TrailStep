import { createHash, randomUUID } from "node:crypto";
import { link, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { errorMessage, isNodeError, isPlainObject } from "../../../json/json.js";

/**
 * Advisory execution lock for one run directory.
 *
 * The lock guarantees that only one process drives a run at a time. It is released when the
 * run process returns — including when the run parks in `waiting`, because a durable wait ends
 * the process and a later `continue` re-acquires. The lock therefore protects against
 * concurrent EXECUTION, not against the run's overall lifetime.
 *
 * A lock left behind by a dead process is detected by pid liveness rather than by cleanup, so
 * a SIGKILL, an OOM, or a power loss cannot permanently brick the run directory.
 */
export const RUN_LOCK_FILE_NAME = "run.lock";

export interface RunLock {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly lastHeartbeatAt: string;
  readonly nonce: string;
}

export type AcquireRunLockResult =
  | { readonly status: "acquired"; readonly lock: RunLock }
  | { readonly status: "held"; readonly lock: RunLock }
  | { readonly status: "stale-replaced"; readonly lock: RunLock; readonly previous: RunLock };

/**
 * Strict ownership observation for callers that mutate a run directory.
 *
 * `unknown` is deliberately distinct from `dead`: a mutation may proceed only
 * when absence is proved (`missing` or an assessable `dead` owner). This seam
 * does not widen the tolerant boolean `isRunLockLive` used by read-only callers.
 */
export type RunLockOwnerState = "live" | "dead" | "unknown";

export type RunLockObservation =
  | { readonly status: "missing" }
  | {
      readonly status: "observed";
      readonly lock: RunLock;
      readonly owner: RunLockOwnerState;
    }
  | { readonly status: "malformed"; readonly message: string }
  | { readonly status: "unreadable"; readonly message: string };

export interface ObserveRunLockOptions {
  /** Test seam. Defaults to probing the operating system with signal 0. */
  readonly ownerProbe?: (pid: number) => RunLockOwnerState;
}

export interface AcquireRunLockOptions {
  readonly runDir: string;
  readonly runId: string;
  /** Test seam. Defaults to `process.pid`. */
  readonly pid?: number;
  /** Test seam. Defaults to `new Date()`. */
  readonly now?: () => Date;
  /** Test seam for pid liveness. Defaults to `isPidAlive`. */
  readonly pidIsAlive?: (pid: number) => boolean;
}

export function runLockPath(runDir: string): string {
  return join(runDir, RUN_LOCK_FILE_NAME);
}

/**
 * Whether a pid currently exists. `EPERM` means the process exists but belongs to another
 * user, which still counts as alive; only `ESRCH` means it is gone.
 *
 * Known limitation: a recycled pid can make a dead run look alive. `startedAt` is recorded so
 * an operator can tell; the lock deliberately prefers a false "alive" over a false "dead",
 * because a false "dead" lets two processes drive one run.
 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "EPERM";
  }
}

/** Read the lock, tolerating a missing, partial, or malformed file. Never throws. */
export async function readRunLock(runDir: string): Promise<RunLock | undefined> {
  let contents: string;
  try {
    contents = await readFile(runLockPath(runDir), "utf8");
  } catch {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    // A torn or half-written lock is treated as absent: the writer is either mid-rename or
    // died, and in both cases there is no holder to respect.
    return undefined;
  }

  return isRunLock(parsed) ? parsed : undefined;
}

/** Whether a lock is held by a process that still exists. */
export function isRunLockLive(
  lock: RunLock | undefined,
  pidIsAlive: (pid: number) => boolean = isPidAlive,
): boolean {
  return lock !== undefined && pidIsAlive(lock.pid);
}

/**
 * Read a lock without collapsing absent, malformed and unreadable data into
 * the same `undefined`. Mutation-safety callers must use this seam instead of
 * `readRunLock`: a malformed or unreadable lock is not proof of absence.
 */
export async function observeRunLock(
  runDir: string,
  options: ObserveRunLockOptions = {},
): Promise<RunLockObservation> {
  let contents: string;
  try {
    contents = await readFile(runLockPath(runDir), "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "missing" };
    }
    return {
      status: "unreadable",
      message: `The run lock at ${runLockPath(runDir)} is unreadable: ${errorMessage(error)}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return {
      status: "malformed",
      message: `The run lock at ${runLockPath(runDir)} is malformed: not valid JSON.`,
    };
  }

  if (!isRunLock(parsed)) {
    return {
      status: "malformed",
      message: `The run lock at ${runLockPath(runDir)} is malformed: it does not match the run-lock schema.`,
    };
  }

  const ownerProbe = options.ownerProbe ?? probeRunLockOwner;
  let owner: RunLockOwnerState;
  try {
    owner = ownerProbe(parsed.pid);
  } catch {
    // A probe that cannot answer is not proof that the owner is gone.
    owner = "unknown";
  }

  return { status: "observed", lock: parsed, owner };
}

/**
 * Strict pid probe: `ESRCH` is the only result that proves the owner is gone.
 * `EPERM` still means the process exists, and every other failure is unknown.
 */
function probeRunLockOwner(pid: number): RunLockOwnerState {
  if (!Number.isInteger(pid) || pid <= 0) {
    return "unknown";
  }
  try {
    process.kill(pid, 0);
    return "live";
  } catch (error) {
    if (isNodeError(error) && error.code === "ESRCH") {
      return "dead";
    }
    if (isNodeError(error) && error.code === "EPERM") {
      return "live";
    }
    return "unknown";
  }
}

/**
 * Take the lock for a run directory.
 *
 * - No lock, or a lock held by a dead pid: acquired (a dead holder's file is replaced).
 * - A lock held by a live pid: `held`, and the caller must not run.
 * `held` is only ever returned with a lock whose owner is observed live: a
 * stale lock that loses reclaim contention (or whose reclaim claim is still
 * being written) is re-read and retried, never reported as a live holder.
 */
export async function acquireRunLock(
  options: AcquireRunLockOptions,
): Promise<AcquireRunLockResult> {
  const pidIsAlive = options.pidIsAlive ?? isPidAlive;
  const now = options.now ?? (() => new Date());

  // Acquisition is atomic at the filesystem boundary:
  // - A fresh lock is published with `link(temp, run.lock)`, which creates the
  //   target only when it does not exist and exposes a complete file.
  // - A stale lock is replaced only by the winner of a claim file keyed to the
  //   stale lock's nonce, so two concurrent reclaimers cannot both win.
  // The loop only retries when another process changed the lock between our
  // read and publish; each iteration re-reads the durable state.
  for (let attempt = 0; attempt < RUN_LOCK_ACQUIRE_ATTEMPTS; attempt += 1) {
    const existing = await readRunLock(options.runDir);
    if (existing !== undefined && pidIsAlive(existing.pid)) {
      return { status: "held", lock: existing };
    }

    const lock = createRunLock(options, now);
    const tempPath = await writeRunLockTemp(options.runDir, lock);
    try {
      if (existing === undefined) {
        if (await tryPublishNewLock(tempPath, options.runDir)) {
          return { status: "acquired", lock };
        }

        // The target exists but did not parse as a lock (another acquirer may
        // have just published, or a torn legacy lock is present). Re-observe
        // before deciding whether this is an acquisition race or a malformed
        // lock that needs replacing.
        const observed = await readRunLock(options.runDir);
        if (observed !== undefined) {
          continue;
        }

        const claimPath = reclaimClaimPath(options.runDir, "malformed");
        if (!(await tryCreateReclaimClaim(claimPath))) {
          await delay(RUN_LOCK_RETRY_DELAY_MS);
          continue;
        }
        try {
          const current = await readRunLock(options.runDir);
          if (current !== undefined && pidIsAlive(current.pid)) {
            return { status: "held", lock: current };
          }
          if (current !== undefined) {
            // The lock became readable as a stale lock while we held the
            // malformed-lock claim; release the claim and contend on that
            // lock's nonce-keyed claim instead of overwriting it.
            await delay(RUN_LOCK_RETRY_DELAY_MS);
            continue;
          }
          await replaceRunLock(tempPath, options.runDir);
          return { status: "acquired", lock };
        } finally {
          await unlink(claimPath).catch(() => undefined);
        }
      }

      const claimPath = reclaimClaimPath(options.runDir, existing.nonce);
      if (!(await tryCreateReclaimClaim(claimPath))) {
        const current = await readRunLock(options.runDir);
        if (current !== undefined && pidIsAlive(current.pid)) {
          return { status: "held", lock: current };
        }
        // Another reclaimer won the claim, the lock changed to another stale
        // lock, or a reclaim claim is still being written (a torn claim is
        // only reclaimable after CLAIM_STALE_GRACE_MS). Retry instead of
        // reporting a dead lock as a live holder.
        await delay(RUN_LOCK_RETRY_DELAY_MS);
        continue;
      }
      try {
        const current = await readRunLock(options.runDir);
        if (current !== undefined && current.nonce === existing.nonce && !pidIsAlive(current.pid)) {
          await replaceRunLock(tempPath, options.runDir);
          return { status: "stale-replaced", lock, previous: existing };
        }
        if (current !== undefined && pidIsAlive(current.pid)) {
          return { status: "held", lock: current };
        }
        // The stale lock changed owner or disappeared between the claim and
        // the replace; re-read and retry rather than reporting a dead lock.
        await delay(RUN_LOCK_RETRY_DELAY_MS);
      } finally {
        await unlink(claimPath).catch(() => undefined);
      }
    } finally {
      await unlink(tempPath).catch(() => undefined);
    }
  }

  const current = await readRunLock(options.runDir);
  if (current !== undefined && pidIsAlive(current.pid)) {
    return { status: "held", lock: current };
  }
  throw new Error(
    `Could not acquire the run lock at ${runLockPath(options.runDir)}: the lock is stale or contended but could not be reclaimed (another writer kept changing it or a reclaim claim is still in flight).`,
  );
}

const RUN_LOCK_ACQUIRE_ATTEMPTS = 50;
const RUN_LOCK_RETRY_DELAY_MS = 10;

function createRunLock(options: AcquireRunLockOptions, now: () => Date): RunLock {
  const timestamp = now().toISOString();
  return {
    schemaVersion: 1,
    runId: options.runId,
    pid: options.pid ?? process.pid,
    startedAt: timestamp,
    lastHeartbeatAt: timestamp,
    nonce: randomUUID(),
  };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function reclaimClaimPath(runDir: string, token: string): string {
  const digest = createHash("sha256").update(token).digest("hex");
  return join(runDir, `${RUN_LOCK_FILE_NAME}.reclaim-${digest}`);
}

/**
 * Claim the exclusive right to replace one specific stale lock. The claim name
 * embeds a digest of the stale nonce, so two processes observing the same dead
 * lock contend on the same file and only one exclusive create succeeds.
 */
async function tryCreateReclaimClaim(claimPath: string): Promise<boolean> {
  const contents = `${JSON.stringify({ pid: process.pid, claimedAt: new Date().toISOString() })}\n`;
  try {
    await writeFile(claimPath, contents, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if (!isNodeError(error) || error.code !== "EEXIST") {
      throw new Error(
        `Could not write the run lock reclaim claim at ${claimPath}: ${errorMessage(error)}`,
        {
          cause: error,
        },
      );
    }
    if (!(await reclaimDeadClaim(claimPath))) {
      return false;
    }
    try {
      await writeFile(claimPath, contents, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (retryError) {
      if (isNodeError(retryError) && retryError.code === "EEXIST") {
        return false;
      }
      throw new Error(
        `Could not write the run lock reclaim claim at ${claimPath}: ${errorMessage(retryError)}`,
        { cause: retryError },
      );
    }
  }
}

/**
 * Remove a reclaim claim left behind by a crashed process, without racing a
 * live claim. The claim is moved to a unique tombstone first; only the process
 * that observes the dead owner in the moved file deletes it.
 */
async function reclaimDeadClaim(claimPath: string): Promise<boolean> {
  let pid: number | undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(claimPath, "utf8"));
    if (isPlainObject(parsed) && typeof parsed.pid === "number" && Number.isInteger(parsed.pid)) {
      pid = parsed.pid;
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return true;
    }
    // A torn claim is only reclaimed once it is old enough that no live writer
    // can still be completing the write.
    try {
      const info = await stat(claimPath);
      if (Date.now() - info.mtimeMs < CLAIM_STALE_GRACE_MS) {
        return false;
      }
    } catch {
      return false;
    }
  }

  if (pid !== undefined && isPidAlive(pid)) {
    return false;
  }

  const tombstone = `${claimPath}.${randomUUID()}.stale`;
  try {
    await rename(claimPath, tombstone);
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT";
  }

  let movedPid: number | undefined;
  try {
    const moved: unknown = JSON.parse(await readFile(tombstone, "utf8"));
    if (isPlainObject(moved) && typeof moved.pid === "number" && Number.isInteger(moved.pid)) {
      movedPid = moved.pid;
    }
  } catch {
    movedPid = undefined;
  }
  if (movedPid !== undefined && isPidAlive(movedPid)) {
    // We moved a live claim that replaced the dead one in the tiny race window;
    // put it back if the path is still free and do not treat it as stale.
    await link(tombstone, claimPath).catch(() => undefined);
    await unlink(tombstone).catch(() => undefined);
    return false;
  }
  await unlink(tombstone).catch(() => undefined);
  return true;
}

const CLAIM_STALE_GRACE_MS = 60_000;

/**
 * Release the lock, but only if this process still owns it. The `nonce` check stops a slow
 * runner from deleting the lock of the process that legitimately took over after it was
 * declared stale.
 */
export async function releaseRunLock(runDir: string, lock: RunLock): Promise<boolean> {
  const current = await readRunLock(runDir);
  if (current === undefined || current.nonce !== lock.nonce) {
    return false;
  }
  try {
    await unlink(runLockPath(runDir));
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT";
  }
}

/**
 * Write the complete lock to a unique temp file in the same directory so a
 * concurrent `readRunLock` never sees a partial lock.
 */
async function writeRunLockTemp(runDir: string, lock: RunLock): Promise<string> {
  const target = runLockPath(runDir);
  const tempPath = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
    return tempPath;
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw new Error(`Could not write the run lock at ${target}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

/** Atomically publish the temp lock only if no lock file exists. */
async function tryPublishNewLock(tempPath: string, runDir: string): Promise<boolean> {
  const target = runLockPath(runDir);
  try {
    await link(tempPath, target);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return false;
    }
    throw new Error(`Could not write the run lock at ${target}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

/** Atomically replace the lock for the winner of a stale-lock claim. */
async function replaceRunLock(tempPath: string, runDir: string): Promise<void> {
  const target = runLockPath(runDir);
  try {
    await rename(tempPath, target);
  } catch (error) {
    throw new Error(`Could not write the run lock at ${target}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

function isRunLock(value: unknown): value is RunLock {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.schemaVersion === 1 &&
    typeof value.runId === "string" &&
    typeof value.pid === "number" &&
    Number.isInteger(value.pid) &&
    typeof value.startedAt === "string" &&
    typeof value.lastHeartbeatAt === "string" &&
    typeof value.nonce === "string"
  );
}
