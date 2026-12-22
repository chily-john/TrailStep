import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { TRAILSTEP_DIR_NAME } from "../../../contracts/trailstep/trailstep.js";
import { isNodeError, isRecord } from "../../../json/json.js";
import { atomicWriteJson } from "../artifacts/artifacts.js";

const STORAGE_LIFECYCLE_STATE_FILE = ".storage-lifecycle.json";
const STORAGE_LIFECYCLE_LOCK_FILE = ".storage-lifecycle.lock";

export type StorageLifecycleEntry = "run" | "open" | "runs";

/** Durable auto-sweep throttle state stored under `.trailstep/.storage-lifecycle.json`. */
export interface StorageLifecycleState {
  readonly schemaVersion: 1;
  readonly lastRunAt: string;
  readonly lastEntry?: StorageLifecycleEntry;
  readonly lastOutcome?: string;
  readonly failures?: number;
}

/** Non-blocking lock owner record stored under `.trailstep/.storage-lifecycle.lock`. */
export interface StorageLifecycleLockOwner {
  readonly pid: number;
  readonly startedAt: string;
  readonly nonce: string;
}

export function storageLifecycleStatePath(projectRoot: string): string {
  return join(projectRoot, TRAILSTEP_DIR_NAME, STORAGE_LIFECYCLE_STATE_FILE);
}

export function storageLifecycleLockPath(projectRoot: string): string {
  return join(projectRoot, TRAILSTEP_DIR_NAME, STORAGE_LIFECYCLE_LOCK_FILE);
}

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
  return {
    schemaVersion: 1,
    lastRunAt: parsed.lastRunAt,
    ...(lastEntry === undefined ? {} : { lastEntry }),
    ...(lastOutcome === undefined ? {} : { lastOutcome }),
    ...(failures === undefined ? {} : { failures }),
  };
}

export async function writeStorageLifecycleState(
  projectRoot: string,
  state: StorageLifecycleState,
): Promise<void> {
  const path = storageLifecycleStatePath(projectRoot);
  await mkdir(dirname(path), { recursive: true });
  await atomicWriteJson(path, state);
}

export async function readStorageLifecycleLock(
  projectRoot: string,
): Promise<StorageLifecycleLockOwner | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(storageLifecycleLockPath(projectRoot), "utf8"));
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

export async function writeStorageLifecycleLock(
  projectRoot: string,
  owner: StorageLifecycleLockOwner,
): Promise<boolean> {
  const path = storageLifecycleLockPath(projectRoot);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, `${JSON.stringify(owner)}\n`, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

export async function releaseStorageLifecycleLock(projectRoot: string): Promise<void> {
  await rm(storageLifecycleLockPath(projectRoot), { force: true });
}

function isLifecycleEntry(value: unknown): value is StorageLifecycleEntry {
  return value === "run" || value === "open" || value === "runs";
}
