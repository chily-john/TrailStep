import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  readStorageLifecycleLock,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  storageLifecycleLockPath,
  storageLifecycleStatePath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "./lifecycle.js";

describe("storage lifecycle machine-local state and lock", () => {
  it("resolves registered paths under .trailstep", async ({ task }) => {
    const projectRoot = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    await rm(projectRoot, { recursive: true, force: true });

    expect(storageLifecycleStatePath(projectRoot)).toBe(
      join(projectRoot, ".trailstep", ".storage-lifecycle.json"),
    );
    expect(storageLifecycleLockPath(projectRoot)).toBe(
      join(projectRoot, ".trailstep", ".storage-lifecycle.lock"),
    );
  });

  it("round-trips lifecycle state and treats malformed state as absent", async ({ task }) => {
    const projectRoot = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    await rm(projectRoot, { recursive: true, force: true });

    await expect(readStorageLifecycleState(projectRoot)).resolves.toBeUndefined();
    const state = {
      schemaVersion: 1,
      lastRunAt: "2026-01-10T00:00:00.000Z",
      lastEntry: "runs",
      lastOutcome: "applied",
      failures: 2,
    } as const;
    await writeStorageLifecycleState(projectRoot, state);
    await expect(readStorageLifecycleState(projectRoot)).resolves.toEqual(state);

    await mkdir(join(projectRoot, ".trailstep"), { recursive: true });
    await writeFile(storageLifecycleStatePath(projectRoot), "{not json\n", "utf8");
    await expect(readStorageLifecycleState(projectRoot)).resolves.toBeUndefined();
  });

  it("acquires the lifecycle lock exclusively, reads it, and releases it", async ({ task }) => {
    const projectRoot = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const owner = {
      pid: 1234,
      startedAt: "2026-01-10T00:00:00.000Z",
      nonce: "lock-owner",
    } as const;

    await expect(writeStorageLifecycleLock(projectRoot, owner)).resolves.toBe(true);
    await expect(
      writeStorageLifecycleLock(projectRoot, { ...owner, nonce: "other" }),
    ).resolves.toBe(false);
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toEqual(owner);

    await releaseStorageLifecycleLock(projectRoot);
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toBeUndefined();
    await expect(writeStorageLifecycleLock(projectRoot, { ...owner, nonce: "next" })).resolves.toBe(
      true,
    );

    await writeFile(storageLifecycleLockPath(projectRoot), JSON.stringify({ pid: "bad" }), "utf8");
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toBeUndefined();
  });
});
