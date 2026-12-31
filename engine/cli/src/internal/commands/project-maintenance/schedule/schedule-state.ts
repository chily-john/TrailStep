import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  atomicWriteJson,
  isPidAlive,
  STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS,
  STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS,
} from "@trailstep/core";

import { parseSchedulesStateDocument, type SchedulesStateDocument } from "./schedule-schema.js";

const SCHEDULES_STATE_RELATIVE_PATH = ".mountain/schedules-state.json";

const LOCK_ACQUIRE_ATTEMPTS = 30;
const LOCK_RETRY_DELAY_MS = 10;
const CLAIM_STALE_GRACE_MS = 60_000;

export function schedulesStatePath(projectRoot: string): string {
  return join(projectRoot, ".mountain", "schedules-state.json");
}

export function schedulesLockPath(projectRoot: string): string {
  return join(projectRoot, ".mountain", "schedules-state.lock");
}

function emptySchedulesState(): SchedulesStateDocument {
  return { schemaVersion: 1, schedules: {} };
}

export interface ScheduleStateReadResult {
  readonly state: SchedulesStateDocument;
  readonly warning?: string;
}

export async function readSchedulesState(projectRoot: string): Promise<ScheduleStateReadResult> {
  let contents: string;
  try {
    contents = await readFile(schedulesStatePath(projectRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { state: emptySchedulesState() };
    }
    return {
      state: emptySchedulesState(),
      warning: corruptStateWarning(),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return { state: emptySchedulesState(), warning: corruptStateWarning() };
  }
  const validated = parseSchedulesStateDocument(parsed);
  if (!validated.ok) {
    return { state: emptySchedulesState(), warning: corruptStateWarning() };
  }
  return { state: validated.value };
}

function corruptStateWarning(): string {
  return `${SCHEDULES_STATE_RELATIVE_PATH} was corrupt or unsupported; recovered an empty schedule state (rewritten on the next successful start).`;
}

export async function writeSchedulesState(
  projectRoot: string,
  state: SchedulesStateDocument,
): Promise<void> {
  await atomicWriteJson(schedulesStatePath(projectRoot), state);
}

export interface ScheduleLockHandle {
  readonly projectRoot: string;
  readonly nonce: string;
}

export interface AcquireScheduleLockOptions {
  readonly projectRoot: string;
  readonly lockClock?: Date;
  readonly ownerPid?: number;
  readonly createNonce?: () => string;
  readonly ownerAlive?: (pid: number) => boolean;
}

interface ScheduleLockOwner {
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly nonce: string;
  readonly createdAt: string;
}

type LockObservation =
  | { readonly status: "missing" }
  | {
      readonly status: "valid";
      readonly owner: ScheduleLockOwner;
      readonly mtimeMs: number;
    }
  | { readonly status: "malformed"; readonly mtimeMs: number };

function parseLockOwner(contents: string): ScheduleLockOwner | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.pid !== "number" ||
    !Number.isInteger(record.pid) ||
    record.pid <= 0 ||
    typeof record.nonce !== "string" ||
    record.nonce.length === 0 ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt))
  ) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    pid: record.pid,
    nonce: record.nonce,
    createdAt: record.createdAt,
  };
}

async function observeLock(lockPath: string): Promise<LockObservation> {
  let contents: string;
  try {
    contents = await readFile(lockPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "missing" };
    }
    const mtimeMs = await statMtimeOrNow(lockPath);
    return { status: "malformed", mtimeMs };
  }
  const owner = parseLockOwner(contents);
  if (owner === undefined) {
    const mtimeMs = await statMtimeOrNow(lockPath);
    return { status: "malformed", mtimeMs };
  }
  const mtimeMs = await statMtimeOrNow(lockPath);
  return { status: "valid", owner, mtimeMs };
}

async function statMtimeOrNow(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return Date.now();
  }
}

function isOwnerStale(
  owner: ScheduleLockOwner,
  nowMs: number,
  pidIsAlive: (pid: number) => boolean,
): boolean {
  if (!pidIsAlive(owner.pid)) {
    return true;
  }
  const createdAtMs = Date.parse(owner.createdAt);
  return !Number.isFinite(createdAtMs) || nowMs - createdAtMs > STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS;
}

interface ClaimHandle {
  readonly release: () => Promise<void>;
}

function claimPathFor(lockPath: string): string {
  const key = createHash("sha256").update(lockPath).digest("hex");
  return join(tmpdir(), `trailstep-schedule-lock-${key}.claim.json`);
}

async function readClaim(
  claimPath: string,
): Promise<{ pid: number; createdAt: number } | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(claimPath, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.pid !== "number" ||
    !Number.isInteger(record.pid) ||
    typeof record.createdAt !== "number" ||
    !Number.isFinite(record.createdAt)
  ) {
    return undefined;
  }
  return { pid: record.pid, createdAt: record.createdAt };
}

async function acquireClaim(
  lockPath: string,
  pidIsAlive: (pid: number) => boolean,
  nowMs: number,
): Promise<ClaimHandle | undefined> {
  const claimPath = claimPathFor(lockPath);
  for (let attempt = 0; attempt < LOCK_ACQUIRE_ATTEMPTS; attempt += 1) {
    const tempPath = `${claimPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tempPath, JSON.stringify({ pid: process.pid, createdAt: nowMs }), "utf8");
    try {
      await link(tempPath, claimPath);
      await unlink(tempPath).catch(() => undefined);
      return {
        release: async () => {
          const current = await readClaim(claimPath);
          if (current?.pid !== process.pid || current.createdAt !== nowMs) {
            return;
          }
          await unlink(claimPath).catch(() => undefined);
        },
      };
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        return undefined;
      }
      const existing = await readClaim(claimPath);
      const active =
        existing !== undefined &&
        nowMs - existing.createdAt < CLAIM_STALE_GRACE_MS &&
        pidIsAlive(existing.pid);
      if (active) {
        return undefined;
      }
      await unlink(claimPath).catch(() => undefined);
    }
  }
  return undefined;
}

export async function acquireScheduleLock(
  options: AcquireScheduleLockOptions,
): Promise<ScheduleLockHandle | undefined> {
  const now = options.lockClock ?? new Date();
  const nowMs = now.getTime();
  const pid = options.ownerPid ?? process.pid;
  const pidIsAlive = options.ownerAlive ?? isPidAlive;
  const nonce = options.createNonce?.() ?? randomUUID();
  const lockPath = schedulesLockPath(options.projectRoot);
  const owner: ScheduleLockOwner = {
    schemaVersion: 1,
    pid,
    nonce,
    createdAt: now.toISOString(),
  };
  await mkdir(dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < LOCK_ACQUIRE_ATTEMPTS; attempt += 1) {
    const observed = await observeLock(lockPath);
    if (observed.status === "valid") {
      if (!isOwnerStale(observed.owner, nowMs, pidIsAlive)) {
        return undefined;
      }
    }
    if (
      observed.status === "malformed" &&
      nowMs - observed.mtimeMs < STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS
    ) {
      return undefined;
    }

    if (observed.status === "missing") {
      const tempPath = await writeLockTemp(lockPath, owner);
      try {
        await link(tempPath, lockPath);
        return { projectRoot: options.projectRoot, nonce };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
      await sleep(LOCK_RETRY_DELAY_MS);
      continue;
    }

    const claim = await acquireClaim(lockPath, pidIsAlive, nowMs);
    if (claim === undefined) {
      await sleep(LOCK_RETRY_DELAY_MS);
      continue;
    }
    try {
      const current = await observeLock(lockPath);
      if (current.status === "valid" && !isOwnerStale(current.owner, nowMs, pidIsAlive)) {
        return undefined;
      }
      if (
        current.status === "malformed" &&
        nowMs - current.mtimeMs < STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS
      ) {
        return undefined;
      }
      const tempPath = await writeLockTemp(lockPath, owner);
      try {
        await rename(tempPath, lockPath);
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
      const verified = await observeLock(lockPath);
      if (verified.status === "valid" && verified.owner.nonce === nonce) {
        return { projectRoot: options.projectRoot, nonce };
      }
      return undefined;
    } finally {
      await claim.release();
    }
  }
  return undefined;
}

async function writeLockTemp(lockPath: string, owner: ScheduleLockOwner): Promise<string> {
  const tempPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempPath, JSON.stringify(owner), "utf8");
  return tempPath;
}

export async function releaseScheduleLock(projectRoot: string, nonce: string): Promise<boolean> {
  const lockPath = schedulesLockPath(projectRoot);
  const observed = await observeLock(lockPath);
  if (observed.status !== "valid" || observed.owner.nonce !== nonce) {
    return false;
  }
  try {
    await unlink(lockPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export async function releaseScheduleLockHandle(handle: ScheduleLockHandle): Promise<void> {
  try {
    await releaseScheduleLock(handle.projectRoot, handle.nonce);
  } catch {
    // Release is best-effort; a stale lock is reclaimed by the next due run.
  }
}
