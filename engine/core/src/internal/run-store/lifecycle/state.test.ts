import { createHash } from "node:crypto";
import { mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../test/fixtures/isolated.test-support.js";
import {
  acquireStorageLifecycleLock,
  readStorageLifecycleLock,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS,
  type StorageLifecycleCleanerSummary,
  storageLifecycleLockPath,
  storageLifecycleStatePath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "./lifecycle.js";

const TEST_ROOT = tmpDir("trailstep-storage-lifecycle-tests-");

describe("storage lifecycle machine-local state and lock", () => {
  it("resolves registered paths under .trailstep", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });

    expect(storageLifecycleStatePath(projectRoot)).toBe(
      join(projectRoot, ".trailstep", ".storage-lifecycle.json"),
    );
    expect(storageLifecycleLockPath(projectRoot)).toBe(
      join(projectRoot, ".trailstep", ".storage-lifecycle.lock"),
    );
  });

  it("round-trips lifecycle state and treats malformed state as absent", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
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

  it("round-trips bounded cleaner summaries and rejects malformed summaries", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });

    const state = {
      schemaVersion: 1,
      lastRunAt: "2026-01-10T00:00:00.000Z",
      lastEntry: "runs",
      lastOutcome: "completed-with-failures",
      failures: 1,
      cleaners: {
        "@mountain/flows#worktrees": {
          outcome: "runtime-error",
          actions: 2,
          skipped: 1,
          failures: 1,
          warnings: 0,
          lastRunAt: "2026-01-10T00:00:00.000Z",
          lastEntry: "run",
        },
      },
    } as const;
    await writeStorageLifecycleState(projectRoot, state);
    await expect(readStorageLifecycleState(projectRoot)).resolves.toEqual(state);

    const invalidSummaries: unknown[] = [
      { "not-a-ref": state.cleaners["@mountain/flows#worktrees"] },
      { "pkg#a": { ...state.cleaners["@mountain/flows#worktrees"], outcome: "bogus" } },
      { "pkg#a": { ...state.cleaners["@mountain/flows#worktrees"], actions: -1 } },
      { "pkg#a": { ...state.cleaners["@mountain/flows#worktrees"], warnings: 1.5 } },
      { "pkg#a": { ...state.cleaners["@mountain/flows#worktrees"], lastEntry: "other" } },
      Object.fromEntries(
        Array.from({ length: 101 }, (_, index) => [
          `pkg#cleaner-${index}`,
          state.cleaners["@mountain/flows#worktrees"],
        ]),
      ),
    ];
    for (const cleaners of invalidSummaries) {
      await writeFile(
        storageLifecycleStatePath(projectRoot),
        `${JSON.stringify({ ...state, cleaners })}\n`,
        "utf8",
      );
      await expect(readStorageLifecycleState(projectRoot)).resolves.toBeUndefined();
    }
  });

  it("deterministically clamps more than 100 cleaner summaries on write so read-back stays valid", async ({
    task,
  }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const cleaners: Record<string, StorageLifecycleCleanerSummary> = Object.fromEntries(
      Array.from({ length: 150 }, (_, index): [string, StorageLifecycleCleanerSummary] => {
        const ref = `pkg#cleaner-${String(149 - index).padStart(3, "0")}`;
        return [
          ref,
          {
            outcome: "ok",
            actions: index,
            skipped: 0,
            failures: 0,
            warnings: 0,
            lastRunAt: "2026-01-10T00:00:00.000Z",
            lastEntry: "runs",
          },
        ];
      }),
    );
    const state = {
      schemaVersion: 1,
      lastRunAt: "2026-01-10T00:00:00.000Z",
      lastEntry: "runs",
      lastOutcome: "applied",
      failures: 0,
      cleaners,
    } as const;

    await writeStorageLifecycleState(projectRoot, state);

    const read = await readStorageLifecycleState(projectRoot);
    expect(read).toBeDefined();
    expect(Object.keys(read?.cleaners ?? {})).toHaveLength(100);
    expect(Object.keys(read?.cleaners ?? {})).toEqual(
      Array.from({ length: 100 }, (_, index) => `pkg#cleaner-${String(index).padStart(3, "0")}`),
    );
    expect(read?.cleaners?.["pkg#cleaner-000"]).toEqual(cleaners["pkg#cleaner-000"]);
    expect(read?.cleaners?.["pkg#cleaner-099"]).toEqual(cleaners["pkg#cleaner-099"]);
    expect(read?.cleaners).not.toHaveProperty("pkg#cleaner-100");
  });

  it("acquires the lifecycle lock exclusively, reads it, and releases it", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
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

    await expect(releaseStorageLifecycleLock(projectRoot, "wrong-nonce")).resolves.toBe(false);
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toEqual(owner);
    await expect(releaseStorageLifecycleLock(projectRoot, "lock-owner")).resolves.toBe(true);
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toBeUndefined();
    await expect(writeStorageLifecycleLock(projectRoot, { ...owner, nonce: "next" })).resolves.toBe(
      true,
    );

    await writeFile(storageLifecycleLockPath(projectRoot), JSON.stringify({ pid: "bad" }), "utf8");
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toBeUndefined();
  });

  it("publishes complete owner JSON atomically so concurrent writers get exactly one winner", async ({
    task,
  }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const owners = Array.from({ length: 6 }, (_, index) => ({
      pid: 1000 + index,
      startedAt: "2026-01-10T00:00:00.000Z",
      nonce: `atomic-${index}`,
    }));

    const results = await Promise.all(
      owners.map((owner) => writeStorageLifecycleLock(projectRoot, owner)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    const winnerIndex = results.findIndex(Boolean);
    const winner = owners[winnerIndex];
    expect(winner).toBeDefined();
    if (winner === undefined) {
      throw new Error("expected one lock winner");
    }
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toEqual(winner);
    const tmpEntries = await stat(join(projectRoot, ".trailstep", "tmp"));
    expect(tmpEntries.isDirectory()).toBe(true);
  });

  it("reclaims a dead or age-stale lock and skips a live fresh lock", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const now = new Date("2026-02-01T00:00:00.000Z");

    const locked = await writeStorageLifecycleLock(projectRoot, {
      pid: 4321,
      startedAt: now.toISOString(),
      nonce: "live-owner",
    });
    expect(locked).toBe(true);
    await expect(
      acquireStorageLifecycleLock(projectRoot, { now, pidIsAlive: () => true }),
    ).resolves.toBeUndefined();

    const oldStartedAt = new Date(
      now.getTime() - STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS - 1000,
    ).toISOString();
    await writeFile(
      storageLifecycleLockPath(projectRoot),
      `${JSON.stringify({ pid: 4321, startedAt: oldStartedAt, nonce: "live-old-owner" })}\n`,
      "utf8",
    );
    const reclaimed = await acquireStorageLifecycleLock(projectRoot, {
      now,
      pid: 999,
      nonce: () => "age-reclaimer",
      pidIsAlive: () => true,
    });
    expect(reclaimed).toEqual({ projectRoot, nonce: "age-reclaimer" });
    await expect(releaseStorageLifecycleLock(projectRoot, "age-reclaimer")).resolves.toBe(true);

    await writeFile(storageLifecycleLockPath(projectRoot), "{bad lock\n", "utf8");
    const fresh = await acquireStorageLifecycleLock(projectRoot, {
      now,
      nonce: () => "fresh-malformed",
    });
    expect(fresh).toBeUndefined();
    const oldMtime = new Date(now.getTime() - 10_000);
    await utimes(storageLifecycleLockPath(projectRoot), oldMtime, oldMtime);
    const recovered = await acquireStorageLifecycleLock(projectRoot, {
      now,
      nonce: () => "malformed-reclaimer",
    });
    expect(recovered).toEqual({ projectRoot, nonce: "malformed-reclaimer" });
    await expect(releaseStorageLifecycleLock(projectRoot, "malformed-reclaimer")).resolves.toBe(
      true,
    );
  });

  it("allows at most one concurrent winner when reclaiming one stale lock", async ({ task }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const now = new Date("2026-02-01T00:00:00.000Z");
    await writeStorageLifecycleLock(projectRoot, {
      pid: 2_147_483_647,
      startedAt: now.toISOString(),
      nonce: "stale-owner",
    });

    const contenders = Array.from({ length: 6 }, (_, index) =>
      acquireStorageLifecycleLock(projectRoot, {
        now,
        nonce: () => `contender-${index}`,
      }),
    );
    const results = await Promise.all(contenders);
    const winners = results.filter((result) => result !== undefined);
    expect(winners).toHaveLength(1);
    const winner = winners[0];
    if (winner === undefined) {
      throw new Error("expected one lock winner");
    }
    await expect(releaseStorageLifecycleLock(projectRoot, winner.nonce)).resolves.toBe(true);
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toBeUndefined();
  });

  it("reclaims a stale lock through a dead-claim check that uses the injected pidIsAlive", async ({
    task,
  }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const now = new Date("2026-02-01T00:00:00.000Z");
    const token = "dead-claim-owner";
    await writeStorageLifecycleLock(projectRoot, {
      pid: 2_147_483_647,
      startedAt: now.toISOString(),
      nonce: token,
    });
    await writeLifecycleClaim(projectRoot, token, process.pid, now);

    const acquired = await acquireStorageLifecycleLock(projectRoot, {
      now,
      pid: 999,
      nonce: () => "dead-claim-reclaimer",
      pidIsAlive: () => false,
    });

    expect(acquired).toEqual({ projectRoot, nonce: "dead-claim-reclaimer" });
    await expect(releaseStorageLifecycleLock(projectRoot, "dead-claim-reclaimer")).resolves.toBe(
      true,
    );
  });

  it("keeps a lifecycle lock claim when the injected pidIsAlive reports its pid alive", async ({
    task,
  }) => {
    const projectRoot = join(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const now = new Date("2026-02-01T00:00:00.000Z");
    const token = "live-claim-owner";
    await writeStorageLifecycleLock(projectRoot, {
      pid: 2_147_483_647,
      startedAt: new Date(now.getTime() - STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS - 1000).toISOString(),
      nonce: token,
    });
    await writeLifecycleClaim(projectRoot, token, 999_999_999, now);

    const acquired = await acquireStorageLifecycleLock(projectRoot, {
      now,
      pid: 999,
      nonce: () => "live-claim-contender",
      pidIsAlive: () => true,
    });

    expect(acquired).toBeUndefined();
    await expect(readStorageLifecycleLock(projectRoot)).resolves.toMatchObject({ nonce: token });
  });
});

async function writeLifecycleClaim(
  projectRoot: string,
  token: string,
  pid: number,
  now: Date,
): Promise<void> {
  const lockName = basename(storageLifecycleLockPath(projectRoot));
  const digest = createHash("sha256").update(token).digest("hex");
  const tmpDir = join(projectRoot, ".trailstep", "tmp");
  await mkdir(tmpDir, { recursive: true });
  await writeFile(
    join(tmpDir, `.${lockName}.claim-${digest}`),
    `${JSON.stringify({ pid, claimedAt: now.toISOString() })}\n`,
    "utf8",
  );
}
