import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import {
  parseStorageCleanerRef,
  trailstepStorageLifecycleLockPath,
  trailstepStorageLifecycleStatePath,
  trailstepTmpDir,
} from "../../../contracts/trailstep/trailstep.js";
import { isNodeError, isRecord } from "../../../json/json.js";
import { atomicWriteJson } from "../artifacts/artifacts.js";
import { isPidAlive } from "../run-lock/run-lock.js";
import {
  STORAGE_LIFECYCLE_CLEANER_OUTCOMES,
  type StorageLifecycleCleanerOutcome,
} from "./cleanup/cleanup.js";

export type StorageLifecycleEntry = "run" | "open" | "runs";

const MAX_STORAGE_LIFECYCLE_CLEANER_SUMMARIES = 100;
const CLEANER_OUTCOMES: ReadonlySet<string> = new Set(STORAGE_LIFECYCLE_CLEANER_OUTCOMES);

/** Bounded durable summary for one configured cleaner, keyed by its ref in state. */
export interface StorageLifecycleCleanerSummary {
  readonly outcome: StorageLifecycleCleanerOutcome;
  readonly actions: number;
  readonly skipped: number;
  readonly failures: number;
  readonly warnings: number;
  readonly lastRunAt?: string;
  readonly lastEntry?: StorageLifecycleEntry;
}

/** Durable auto-sweep throttle state stored under `.trailstep/.storage-lifecycle.json`. */
export interface StorageLifecycleState {
  readonly schemaVersion: 1;
  readonly lastRunAt: string;
  readonly lastEntry?: StorageLifecycleEntry;
  readonly lastOutcome?: string;
  readonly failures?: number;
  readonly cleaners?: Readonly<Record<string, StorageLifecycleCleanerSummary>>;
}

/**
 * Bound the durable per-cleaner summary map to the read contract's cap. Writes
 * deterministically keep the first sorted refs so a configuration with more
 * cleaners cannot persist a state document that its own reader rejects.
 */
function boundCleanerSummaries(
  cleaners: Readonly<Record<string, StorageLifecycleCleanerSummary>> | undefined,
): Readonly<Record<string, StorageLifecycleCleanerSummary>> | undefined {
  if (cleaners === undefined) {
    return undefined;
  }
  const refs = Object.keys(cleaners);
  if (refs.length <= MAX_STORAGE_LIFECYCLE_CLEANER_SUMMARIES) {
    return cleaners;
  }
  const bounded: Record<string, StorageLifecycleCleanerSummary> = {};
  for (const ref of refs
    .sort((left, right) => left.localeCompare(right))
    .slice(0, MAX_STORAGE_LIFECYCLE_CLEANER_SUMMARIES)) {
    const summary = cleaners[ref];
    if (summary !== undefined) {
      bounded[ref] = summary;
    }
  }
  return bounded;
}

/** Non-blocking lock owner record stored under `.trailstep/.storage-lifecycle.lock`. */
export interface StorageLifecycleLockOwner {
  readonly pid: number;
  readonly startedAt: string;
  readonly nonce: string;
}

/** Exclusive handle returned by a successful non-blocking lock acquisition. */
export interface StorageLifecycleLockHandle {
  readonly projectRoot: string;
  readonly nonce: string;
}

export interface AcquireStorageLifecycleLockOptions {
  readonly now?: Date;
  readonly pid?: number;
  readonly nonce?: () => string;
  readonly pidIsAlive?: (pid: number) => boolean;
}

export const storageLifecycleStatePath = trailstepStorageLifecycleStatePath;
export const storageLifecycleLockPath = trailstepStorageLifecycleLockPath;

/**
 * A live-pid lifecycle lock older than 24h is treated as stale (pid reuse
 * escape hatch). A sweep holds the lock only for its execution window, so a
 * day-old owner is assumed to be a recycled pid rather than a live sweeper.
 */
export const STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * Malformed/unreadable lock grace before reclaim. Atomic publication never
 * exposes a partial owner file to readers, so a short window only protects
 * against a legacy/torn file being reclaimed while a writer is still flushing.
 */
export const STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS = 5_000;

const STORAGE_LIFECYCLE_LOCK_ACQUIRE_ATTEMPTS = 50;
const STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS = 10;
const STORAGE_LIFECYCLE_LOCK_CLAIM_STALE_GRACE_MS = 60_000;

type StorageLifecycleLockObservation =
  | { readonly status: "missing" }
  | {
      readonly status: "valid";
      readonly owner: StorageLifecycleLockOwner;
      readonly mtimeMs: number;
    }
  | { readonly status: "malformed"; readonly mtimeMs: number }
  | { readonly status: "unreadable"; readonly mtimeMs: number };

export async function readStorageLifecycleState(
  projectRoot: string,
): Promise<StorageLifecycleState | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(storageLifecycleStatePath(projectRoot), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || typeof parsed.lastRunAt !== "string") {
    return undefined;
  }
  const lastEntry = parsed.lastEntry;
  if (lastEntry !== undefined && !isLifecycleEntry(lastEntry)) {
    return undefined;
  }
  const lastOutcome = parsed.lastOutcome;
  if (lastOutcome !== undefined && typeof lastOutcome !== "string") {
    return undefined;
  }
  const failures = parsed.failures;
  if (
    failures !== undefined &&
    (typeof failures !== "number" || !Number.isInteger(failures) || failures < 0)
  ) {
    return undefined;
  }
  const cleaners =
    parsed.cleaners === undefined ? undefined : parseCleanerSummaries(parsed.cleaners);
  if (parsed.cleaners !== undefined && cleaners === undefined) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    lastRunAt: parsed.lastRunAt,
    ...(lastEntry === undefined ? {} : { lastEntry }),
    ...(lastOutcome === undefined ? {} : { lastOutcome }),
    ...(failures === undefined ? {} : { failures }),
    ...(cleaners === undefined ? {} : { cleaners }),
  };
}

function parseCleanerSummaries(
  value: unknown,
): Readonly<Record<string, StorageLifecycleCleanerSummary>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const refs = Object.keys(value);
  if (refs.length > MAX_STORAGE_LIFECYCLE_CLEANER_SUMMARIES) {
    return undefined;
  }
  const summaries: Record<string, StorageLifecycleCleanerSummary> = {};
  for (const ref of refs) {
    if (!parseStorageCleanerRef(ref).ok) {
      return undefined;
    }
    const summary = parseCleanerSummary(value[ref]);
    if (summary === undefined) {
      return undefined;
    }
    summaries[ref] = summary;
  }
  return summaries;
}

function parseCleanerSummary(value: unknown): StorageLifecycleCleanerSummary | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { outcome, actions, skipped, failures, warnings, lastRunAt, lastEntry } = value;
  if (typeof outcome !== "string" || !CLEANER_OUTCOMES.has(outcome)) {
    return undefined;
  }
  if (!isCount(actions) || !isCount(skipped) || !isCount(failures) || !isCount(warnings)) {
    return undefined;
  }
  if (lastRunAt !== undefined && typeof lastRunAt !== "string") {
    return undefined;
  }
  if (lastEntry !== undefined && !isLifecycleEntry(lastEntry)) {
    return undefined;
  }
  return {
    outcome: outcome as StorageLifecycleCleanerOutcome,
    actions,
    skipped,
    failures,
    warnings,
    ...(lastRunAt === undefined ? {} : { lastRunAt }),
    ...(lastEntry === undefined ? {} : { lastEntry }),
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export async function writeStorageLifecycleState(
  projectRoot: string,
  state: StorageLifecycleState,
): Promise<void> {
  const path = storageLifecycleStatePath(projectRoot);
  await mkdir(dirname(path), { recursive: true });
  const cleaners = boundCleanerSummaries(state.cleaners);
  await atomicWriteJson(path, cleaners === state.cleaners ? state : { ...state, cleaners });
}

export async function readStorageLifecycleLock(
  projectRoot: string,
): Promise<StorageLifecycleLockOwner | undefined> {
  let contents: string;
  try {
    contents = await readFile(storageLifecycleLockPath(projectRoot), "utf8");
  } catch {
    return undefined;
  }
  return parseStorageLifecycleLockOwner(contents);
}

/**
 * Atomically publish a complete lock owner file. The owner JSON is written to
 * a unique temp file under the registered tmp root, then hard-linked into the
 * lock path: `link` fails atomically with EEXIST when another owner holds the
 * lock and never exposes a partial write.
 */
export async function writeStorageLifecycleLock(
  projectRoot: string,
  owner: StorageLifecycleLockOwner,
): Promise<boolean> {
  const path = storageLifecycleLockPath(projectRoot);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = await writeStorageLifecycleLockTemp(projectRoot, owner);
  try {
    return await tryPublishStorageLifecycleLock(tempPath, projectRoot);
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}

/**
 * Ownership-checked atomic release: only removes the lock when the current
 * lock still carries the caller's nonce. Releases and stale reclaims contend
 * on a per-nonce claim file, so a slow releaser can never delete a fresh lock
 * published by another owner.
 */
export async function releaseStorageLifecycleLock(
  projectRoot: string,
  nonce: string,
): Promise<boolean> {
  const nowMs = Date.now();
  for (let attempt = 0; attempt < STORAGE_LIFECYCLE_LOCK_ACQUIRE_ATTEMPTS; attempt += 1) {
    const observed = await observeStorageLifecycleLock(projectRoot);
    if (observed.status !== "valid" || observed.owner.nonce !== nonce) {
      return false;
    }
    if (!(await tryCreateStorageLifecycleLockClaim(projectRoot, nonce, nowMs))) {
      await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
      continue;
    }
    try {
      const current = await observeStorageLifecycleLock(projectRoot);
      if (current.status !== "valid" || current.owner.nonce !== nonce) {
        return false;
      }
      try {
        await unlink(storageLifecycleLockPath(projectRoot));
        return true;
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          return false;
        }
        throw error;
      }
    } finally {
      await unlink(storageLifecycleLockClaimPath(projectRoot, nonce)).catch(() => undefined);
    }
  }
  return false;
}

/**
 * Non-blocking exclusive acquisition of the machine-local lifecycle lock.
 *
 * Atomic publication via link guarantees no reader sees a partial lock. A lock
 * is stale when its pid is dead, its live-pid owner is older than
 * STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS, or its content is malformed/unreadable
 * beyond STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS. Stale replacement and
 * release both happen only while holding a claim file keyed to the lock nonce
 * (or `malformed`), and replacement atomically renames a complete temp lock
 * over the stale path; concurrent contenders can therefore never produce more
 * than one winning handle. Contention returns undefined so a trigger skips.
 */
export async function acquireStorageLifecycleLock(
  projectRoot: string,
  options: AcquireStorageLifecycleLockOptions = {},
): Promise<StorageLifecycleLockHandle | undefined> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const pid = options.pid ?? process.pid;
  const pidIsAlive = options.pidIsAlive ?? isPidAlive;
  const nonce = options.nonce?.() ?? randomUUID();
  const owner: StorageLifecycleLockOwner = { pid, startedAt: now.toISOString(), nonce };
  let tempPath: string | undefined;
  const ensureTempPath = async (): Promise<string> => {
    tempPath ??= await writeStorageLifecycleLockTemp(projectRoot, owner);
    return tempPath;
  };

  try {
    for (let attempt = 0; attempt < STORAGE_LIFECYCLE_LOCK_ACQUIRE_ATTEMPTS; attempt += 1) {
      const observed = await observeStorageLifecycleLock(projectRoot);
      if (observed.status === "valid") {
        if (
          !isStorageLifecycleLockOwnerStale(observed.owner, observed.mtimeMs, nowMs, pidIsAlive)
        ) {
          return undefined;
        }
        const token = observed.owner.nonce;
        if (!(await tryCreateStorageLifecycleLockClaim(projectRoot, token, nowMs, pidIsAlive))) {
          await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
          continue;
        }
        try {
          const current = await observeStorageLifecycleLock(projectRoot);
          if (current.status === "valid") {
            if (
              !isStorageLifecycleLockOwnerStale(current.owner, current.mtimeMs, nowMs, pidIsAlive)
            ) {
              return undefined;
            }
            if (current.owner.nonce !== token) {
              await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
              continue;
            }
            await replaceStorageLifecycleLock(await ensureTempPath(), projectRoot);
            return { projectRoot, nonce };
          }
          if (current.status === "missing") {
            await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
            continue;
          }
          await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
          continue;
        } finally {
          await unlink(storageLifecycleLockClaimPath(projectRoot, token)).catch(() => undefined);
        }
      }

      if (observed.status === "malformed" || observed.status === "unreadable") {
        if (nowMs - observed.mtimeMs < STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS) {
          return undefined;
        }
        const token = "malformed";
        if (!(await tryCreateStorageLifecycleLockClaim(projectRoot, token, nowMs, pidIsAlive))) {
          await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
          continue;
        }
        try {
          const current = await observeStorageLifecycleLock(projectRoot);
          if (current.status === "missing") {
            await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
            continue;
          }
          if (current.status === "valid") {
            continue;
          }
          if (nowMs - current.mtimeMs < STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS) {
            return undefined;
          }
          await replaceStorageLifecycleLock(await ensureTempPath(), projectRoot);
          return { projectRoot, nonce };
        } finally {
          await unlink(storageLifecycleLockClaimPath(projectRoot, token)).catch(() => undefined);
        }
      }

      if (await tryPublishStorageLifecycleLock(await ensureTempPath(), projectRoot)) {
        return { projectRoot, nonce };
      }
      await delay(STORAGE_LIFECYCLE_LOCK_RETRY_DELAY_MS);
    }
    return undefined;
  } finally {
    if (tempPath !== undefined) {
      await unlink(tempPath).catch(() => undefined);
    }
  }
}

function isLifecycleEntry(value: unknown): value is StorageLifecycleEntry {
  return value === "run" || value === "open" || value === "runs";
}

function parseStorageLifecycleLockOwner(contents: string): StorageLifecycleLockOwner | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { pid, startedAt, nonce } = parsed;
  if (
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof startedAt !== "string" ||
    typeof nonce !== "string" ||
    nonce.length === 0
  ) {
    return undefined;
  }
  return { pid, startedAt, nonce };
}

async function observeStorageLifecycleLock(
  projectRoot: string,
): Promise<StorageLifecycleLockObservation> {
  const path = storageLifecycleLockPath(projectRoot);
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "missing" };
    }
    return { status: "unreadable", mtimeMs: await lockMtimeMs(path, Date.now()) };
  }
  let mtimeMs: number;
  try {
    mtimeMs = (await stat(path)).mtimeMs;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "missing" };
    }
    return { status: "unreadable", mtimeMs: Date.now() };
  }
  const owner = parseStorageLifecycleLockOwner(contents);
  return owner === undefined
    ? { status: "malformed", mtimeMs }
    : { status: "valid", owner, mtimeMs };
}

async function lockMtimeMs(path: string, fallbackMs: number): Promise<number> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return fallbackMs;
  }
}

function isStorageLifecycleLockOwnerStale(
  owner: StorageLifecycleLockOwner,
  mtimeMs: number,
  nowMs: number,
  pidIsAlive: (pid: number) => boolean,
): boolean {
  if (!pidIsAlive(owner.pid)) {
    return true;
  }
  const startedMs = Date.parse(owner.startedAt);
  const ageMs = nowMs - (Number.isFinite(startedMs) ? startedMs : mtimeMs);
  return ageMs > STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS;
}

async function writeStorageLifecycleLockTemp(
  projectRoot: string,
  owner: StorageLifecycleLockOwner,
): Promise<string> {
  const tmpDir = trailstepTmpDir(projectRoot);
  await mkdir(tmpDir, { recursive: true });
  const lockName = basename(storageLifecycleLockPath(projectRoot));
  const tempPath = join(tmpDir, `.${lockName}.${owner.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, `${JSON.stringify(owner)}\n`, "utf8");
    return tempPath;
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

async function tryPublishStorageLifecycleLock(
  tempPath: string,
  projectRoot: string,
): Promise<boolean> {
  try {
    await link(tempPath, storageLifecycleLockPath(projectRoot));
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

async function replaceStorageLifecycleLock(tempPath: string, projectRoot: string): Promise<void> {
  await rename(tempPath, storageLifecycleLockPath(projectRoot));
}

function storageLifecycleLockClaimPath(projectRoot: string, token: string): string {
  const lockName = basename(storageLifecycleLockPath(projectRoot));
  const digest = createHash("sha256").update(token).digest("hex");
  return join(trailstepTmpDir(projectRoot), `.${lockName}.claim-${digest}`);
}

async function tryCreateStorageLifecycleLockClaim(
  projectRoot: string,
  token: string,
  nowMs: number,
  pidIsAlive: (pid: number) => boolean = isPidAlive,
): Promise<boolean> {
  const claimPath = storageLifecycleLockClaimPath(projectRoot, token);
  await mkdir(trailstepTmpDir(projectRoot), { recursive: true });
  const contents = `${JSON.stringify({ pid: process.pid, claimedAt: new Date(nowMs).toISOString() })}\n`;
  try {
    await writeFile(claimPath, contents, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if (!isNodeError(error) || error.code !== "EEXIST") {
      throw error;
    }
    if (!(await reclaimDeadStorageLifecycleLockClaim(claimPath, nowMs, pidIsAlive))) {
      return false;
    }
    try {
      await writeFile(claimPath, contents, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (retryError) {
      if (isNodeError(retryError) && retryError.code === "EEXIST") {
        return false;
      }
      throw retryError;
    }
  }
}

async function reclaimDeadStorageLifecycleLockClaim(
  claimPath: string,
  nowMs: number,
  pidIsAlive: (pid: number) => boolean,
): Promise<boolean> {
  let pid: number | undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(claimPath, "utf8"));
    if (isRecord(parsed) && typeof parsed.pid === "number" && Number.isInteger(parsed.pid)) {
      pid = parsed.pid;
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return true;
    }
    try {
      const info = await stat(claimPath);
      if (nowMs - info.mtimeMs < STORAGE_LIFECYCLE_LOCK_CLAIM_STALE_GRACE_MS) {
        return false;
      }
    } catch (statError) {
      if (isNodeError(statError) && statError.code === "ENOENT") {
        return true;
      }
      return false;
    }
  }
  if (pid !== undefined && pidIsAlive(pid)) {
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
    if (isRecord(moved) && typeof moved.pid === "number" && Number.isInteger(moved.pid)) {
      movedPid = moved.pid;
    }
  } catch {
    movedPid = undefined;
  }
  if (movedPid !== undefined && pidIsAlive(movedPid)) {
    await link(tombstone, claimPath).catch(() => undefined);
    await unlink(tombstone).catch(() => undefined);
    return false;
  }
  await unlink(tombstone).catch(() => undefined);
  return true;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
