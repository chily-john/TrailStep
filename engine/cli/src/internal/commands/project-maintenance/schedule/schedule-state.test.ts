import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  acquireScheduleLock,
  readSchedulesState,
  releaseScheduleLock,
  schedulesLockPath,
  schedulesStatePath,
  writeSchedulesState,
} from "./schedule-state.js";

async function project(taskId: string): Promise<string> {
  const cwd = resolve(join("node_modules", ".tmp-trailstep-schedule-tests", taskId));
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
  return cwd;
}

async function writeLock(cwd: string, contents: string): Promise<void> {
  await mkdir(join(cwd, ".mountain"), { recursive: true });
  await writeFile(schedulesLockPath(cwd), contents, "utf8");
}

describe("schedule state", () => {
  it("reads missing state as empty and round-trips persisted state", async ({ task }) => {
    const cwd = await project(task.id);
    await expect(readSchedulesState(cwd)).resolves.toEqual({
      state: { schemaVersion: 1, schedules: {} },
    });
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);

    const state = {
      schemaVersion: 1 as const,
      schedules: {
        alpha: {
          lastStartedAt: "2026-01-01T00:00:00.000Z",
          lastRunId: "review-20260101-000000-aabbccdd",
        },
      },
    };
    await writeSchedulesState(cwd, state);
    await expect(readSchedulesState(cwd)).resolves.toEqual({ state });
    const entries = await readdir(join(cwd, ".mountain"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("recovers corrupt or unsupported state with a bounded warning", async ({ task }) => {
    const cwd = await project(task.id);
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(schedulesStatePath(cwd), "{broken", "utf8");
    const corrupt = await readSchedulesState(cwd);
    expect(corrupt.state).toEqual({ schemaVersion: 1, schedules: {} });
    expect(corrupt.warning).toContain(".mountain/schedules-state.json");
    await writeFile(
      schedulesStatePath(cwd),
      JSON.stringify({ schemaVersion: 2, schedules: {} }),
      "utf8",
    );
    const unsupported = await readSchedulesState(cwd);
    expect(unsupported.state).toEqual({ schemaVersion: 1, schedules: {} });
    expect(unsupported.warning).toBeDefined();
  });
});

describe("schedule lock", () => {
  it("acquires once, rejects concurrent acquisition, and releases only with the owner nonce", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    const now = new Date("2026-01-01T00:00:00.000Z");
    const handle = await acquireScheduleLock({
      projectRoot: cwd,
      lockClock: now,
      createNonce: () => "owner-1",
    });
    expect(handle).toEqual({ projectRoot: cwd, nonce: "owner-1" });
    await expect(
      acquireScheduleLock({ projectRoot: cwd, lockClock: now, createNonce: () => "owner-2" }),
    ).resolves.toBeUndefined();
    await expect(releaseScheduleLock(cwd, "wrong-nonce")).resolves.toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(true);
    await expect(releaseScheduleLock(cwd, "owner-1")).resolves.toBe(true);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
    const entries = await readdir(join(cwd, ".mountain"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("reclaims dead-owner and old live-owner locks", async ({ task }) => {
    const cwd = await project(task.id);
    const now = new Date("2026-01-02T00:00:00.000Z");
    await writeLock(
      cwd,
      JSON.stringify({
        schemaVersion: 1,
        pid: 999999,
        nonce: "dead",
        createdAt: now.toISOString(),
      }),
    );
    const dead = await acquireScheduleLock({
      projectRoot: cwd,
      lockClock: now,
      createNonce: () => "new-dead",
      ownerAlive: () => false,
    });
    expect(dead?.nonce).toBe("new-dead");
    await releaseScheduleLock(cwd, "new-dead");

    await writeLock(
      cwd,
      JSON.stringify({
        schemaVersion: 1,
        pid: 12345,
        nonce: "old-live",
        createdAt: "2025-12-31T00:00:00.000Z",
      }),
    );
    const old = await acquireScheduleLock({
      projectRoot: cwd,
      lockClock: now,
      createNonce: () => "new-old",
      ownerAlive: () => true,
    });
    expect(old?.nonce).toBe("new-old");
  });

  it("honors the malformed-lock grace window before reclaiming", async ({ task }) => {
    const cwd = await project(task.id);
    const now = new Date();
    await writeLock(cwd, "not-json");
    await expect(
      acquireScheduleLock({ projectRoot: cwd, lockClock: now, createNonce: () => "early" }),
    ).resolves.toBeUndefined();

    const old = new Date(now.getTime() - 10_000);
    await utimes(schedulesLockPath(cwd), old, old);
    const handle = await acquireScheduleLock({
      projectRoot: cwd,
      lockClock: now,
      createNonce: () => "late",
    });
    expect(handle?.nonce).toBe("late");
    const contents = await readFile(schedulesLockPath(cwd), "utf8");
    expect(JSON.parse(contents)).toMatchObject({ schemaVersion: 1, nonce: "late" });
  });
});
