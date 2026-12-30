import { chmod, lstat, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import {
  type AgentSessionRecord,
  trailstepSessionDir,
  trailstepSessionRecordPath,
  trailstepSessionsDir,
} from "../../../../contracts/trailstep/trailstep.js";
import { writeAgentSessionRecordArtifact } from "../../artifacts/artifacts.js";
import { applyStorageLifecycle, planStorageLifecycle } from "../lifecycle.js";

const TEST_ROOT = tmpDir("trailstep-storage-s2-tests-");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-02-01T00:00:00.000Z");
const RUN_POLICY_OFF = {
  enabled: true,
  archiveAfterDays: false as const,
  deleteAfterDays: false as const,
};

async function setup(taskId: string) {
  const cwd = join(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  await mkdir(trailstepSessionsDir(cwd), { recursive: true });
  return { cwd, trailstepRoot, runsRoot };
}

function recordFor(
  cwd: string,
  id: string,
  status: AgentSessionRecord["status"],
  timestamps: {
    readonly createdAt: string;
    readonly completedAt?: string;
    readonly failedAt?: string;
  },
): AgentSessionRecord {
  return {
    id,
    createdAt: timestamps.createdAt,
    requestedName: null,
    resolvedTarget: { provider: "claude" },
    provider: "claude",
    launch: { backend: "built-in-provider", mode: "inherited-stdio" },
    paths: {
      sessionJson: trailstepSessionRecordPath(cwd, id),
      launchPrompt: join(trailstepSessionDir(cwd, id), "launch-prompt.md"),
    },
    status,
    ...(timestamps.completedAt === undefined ? {} : { completedAt: timestamps.completedAt }),
    ...(timestamps.failedAt === undefined ? {} : { failedAt: timestamps.failedAt }),
  };
}

async function seedRecord(
  cwd: string,
  id: string,
  status: AgentSessionRecord["status"],
  timestamps: {
    readonly createdAt: string;
    readonly completedAt?: string;
    readonly failedAt?: string;
  },
): Promise<string> {
  const dir = trailstepSessionDir(cwd, id);
  await mkdir(dir, { recursive: true });
  await writeAgentSessionRecordArtifact(
    trailstepSessionRecordPath(cwd, id),
    recordFor(cwd, id, status, timestamps),
  );
  return dir;
}

describe("terminal session retention cleanup", () => {
  it("hard-deletes old completed/failed sessions, preserves launching/young/malformed/missing/symlink records, and never archives", async ({
    task,
  }) => {
    const { cwd, trailstepRoot, runsRoot } = await setup(task.id);
    const oldCompleted = await seedRecord(cwd, "session-old-completed", "completed", {
      createdAt: new Date(NOW.getTime() - 50 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
    });
    const oldFailed = await seedRecord(cwd, "session-old-failed", "failed", {
      createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
      failedAt: new Date(NOW.getTime() - 31 * DAY_MS).toISOString(),
    });
    const fallbackFailed = await seedRecord(cwd, "session-fallback-failed", "failed", {
      createdAt: new Date(NOW.getTime() - 45 * DAY_MS).toISOString(),
    });
    const fallbackInvalidCompleted = await seedRecord(
      cwd,
      "session-fallback-invalid",
      "completed",
      {
        createdAt: new Date(NOW.getTime() - 45 * DAY_MS).toISOString(),
        completedAt: "not-a-timestamp",
      },
    );
    const keepByCompleted = await seedRecord(cwd, "session-keep-by-completed", "completed", {
      createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
    });
    const deleteByCompleted = await seedRecord(cwd, "session-delete-by-completed", "completed", {
      createdAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
    });
    const keepByFailed = await seedRecord(cwd, "session-keep-by-failed", "failed", {
      createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
      failedAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
    });
    const deleteByFailed = await seedRecord(cwd, "session-delete-by-failed", "failed", {
      createdAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
      failedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
    });
    const youngCompleted = await seedRecord(cwd, "session-young", "completed", {
      createdAt: new Date(NOW.getTime() - 20 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 5 * DAY_MS).toISOString(),
    });
    const oldLaunching = await seedRecord(cwd, "session-launching", "launching", {
      createdAt: new Date(NOW.getTime() - 90 * DAY_MS).toISOString(),
    });
    const malformedDir = trailstepSessionDir(cwd, "session-malformed");
    await mkdir(malformedDir, { recursive: true });
    await writeFile(join(malformedDir, "session.json"), "{not json", "utf8");
    const invalidShapeDir = trailstepSessionDir(cwd, "session-invalid");
    await mkdir(invalidShapeDir, { recursive: true });
    await writeFile(
      join(invalidShapeDir, "session.json"),
      JSON.stringify({ id: "session-invalid", status: "completed" }),
      "utf8",
    );
    const missingDir = trailstepSessionDir(cwd, "session-missing");
    await mkdir(missingDir, { recursive: true });
    const symlinkDir = trailstepSessionDir(cwd, "session-symlink");
    await mkdir(join(runsRoot, "target-dir"), { recursive: true });
    await writeFile(join(runsRoot, "target-dir", "session.json"), "{not json", "utf8");
    await symlink(join(runsRoot, "target-dir"), symlinkDir);

    const policy = { ...RUN_POLICY_OFF };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.map((action) => `${action.action}:${action.target}`).sort()).toEqual([
      "session-delete:session-delete-by-completed",
      "session-delete:session-delete-by-failed",
      "session-delete:session-fallback-failed",
      "session-delete:session-fallback-invalid",
      "session-delete:session-old-completed",
      "session-delete:session-old-failed",
    ]);
    expect(
      planned.some((action) => action.action === "archive" || action.action === "delete-archive"),
    ).toBe(false);

    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.failures).toEqual([]);
    expect(result.applied.map((action) => action.target).sort()).toEqual([
      "session-delete-by-completed",
      "session-delete-by-failed",
      "session-fallback-failed",
      "session-fallback-invalid",
      "session-old-completed",
      "session-old-failed",
    ]);
    for (const removed of [
      oldCompleted,
      oldFailed,
      fallbackFailed,
      fallbackInvalidCompleted,
      deleteByCompleted,
      deleteByFailed,
    ]) {
      await expect(lstat(removed)).rejects.toMatchObject({ code: "ENOENT" });
    }
    for (const kept of [
      keepByCompleted,
      keepByFailed,
      youngCompleted,
      oldLaunching,
      malformedDir,
      invalidShapeDir,
      missingDir,
      symlinkDir,
    ]) {
      await expect(lstat(kept)).resolves.toBeDefined();
    }
    await expect(lstat(join(runsRoot, "target-dir", "session.json"))).resolves.toBeDefined();
    await expect(lstat(join(trailstepRoot, "runs", ".archive"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // Repeated planning is stable (nothing left to delete).
    await expect(planStorageLifecycle({ cwd, runsRoot, policy, now: NOW })).resolves.toEqual([]);
  });

  it("obeys the global enabled:false opt-out for session deletion", async ({ task }) => {
    const { cwd, runsRoot } = await setup(task.id);
    const oldCompleted = await seedRecord(cwd, "session-old", "completed", {
      createdAt: new Date(NOW.getTime() - 50 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 50 * DAY_MS).toISOString(),
    });
    const policy = { ...RUN_POLICY_OFF, enabled: false };
    await expect(planStorageLifecycle({ cwd, runsRoot, policy, now: NOW })).resolves.toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.planned).toEqual([]);
    expect(result.applied).toEqual([]);
    await expect(lstat(oldCompleted)).resolves.toBeDefined();
  });
  it("skips session cleanup when the sessions container is a symlink and touches nothing outside", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setup(task.id);
    await rm(trailstepSessionsDir(cwd), { recursive: true, force: true });
    const outside = join(cwd, "outside-sessions");
    const outsideSession = join(outside, "session-old");
    await mkdir(outsideSession, { recursive: true });
    await writeAgentSessionRecordArtifact(
      join(outsideSession, "session.json"),
      recordFor(cwd, "session-old", "completed", {
        createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
        completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
      }),
    );
    await symlink(outside, trailstepSessionsDir(cwd));

    const policy = { ...RUN_POLICY_OFF };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.filter((action) => action.action.startsWith("session-"))).toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.failures).toEqual([]);
    expect(result.applied.filter((action) => action.action.startsWith("session-"))).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("session cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(outsideSession)).resolves.toBeDefined();
  });

  it("reports a session delete failure and continues the sweep", async ({ task }) => {
    const { cwd, runsRoot } = await setup(task.id);
    const failing = await seedRecord(cwd, "session-fail", "completed", {
      createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
    });
    const ok = await seedRecord(cwd, "session-ok", "completed", {
      createdAt: new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
      completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
    });
    const policy = { ...RUN_POLICY_OFF };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.map((action) => action.target).sort()).toEqual(["session-fail", "session-ok"]);
    await chmod(failing, 0o555);
    try {
      const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0]).toMatchObject({
        action: "session-delete",
        target: "session-fail",
      });
      expect(result.applied.map((action) => action.target)).toEqual(["session-ok"]);
      await expect(lstat(failing)).resolves.toBeDefined();
      await expect(lstat(ok)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await chmod(failing, 0o755);
    }
  });
});
