import { mkdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  pinRun,
  planStorageLifecycle,
  readStorageLifecycleLock,
  readStorageLifecycleState,
  resolveStorageLifecyclePolicy,
  trailstepStorageLifecycleLockPath,
  trailstepStorageLifecycleStatePath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { runStorageLifecycleIfDue } from "./storage-lifecycle.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-02-01T00:00:00.000Z");

async function setupProject(task: { readonly id: string }, variant: string): Promise<string> {
  const cwd = resolve(
    join("node_modules", ".tmp-trailstep-auto-storage-tests", `${task.id}-${variant}`),
  );
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, ".git"), { recursive: true });
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  return cwd;
}

async function writeTerminalRun(cwd: string, runId: string, timestamp: string): Promise<void> {
  const runDir = join(cwd, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine(runId, "workflow.started", timestamp)}\n${eventLine(runId, "workflow.completed", timestamp)}\n`,
    "utf8",
  );
}

function eventLine(runId: string, type: string, timestamp: string): string {
  return JSON.stringify({
    id: `${runId}-${type}`,
    runId,
    workflowId: "auto-storage-workflow",
    type,
    timestamp,
    schemaVersion: "v0",
    payload: {},
  });
}

async function writeConfig(
  cwd: string,
  scope: "global" | "project" | "local",
  lifecycle: Record<string, unknown>,
): Promise<void> {
  const directory = scope === "global" ? join(cwd, "home", ".trailstep") : join(cwd, ".trailstep");
  const fileName = scope === "local" ? "config-local.json" : "config.json";
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, fileName),
    `${JSON.stringify({ storage: { lifecycle } }, null, 2)}\n`,
    "utf8",
  );
}

function runOptions(cwd: string, entry: "run" | "open" | "runs", now = NOW) {
  const warnings: string[] = [];
  return {
    warnings,
    options: {
      projectRoot: cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      entry,
      homeDir: join(cwd, "home"),
      now,
      warn: (line: string) => warnings.push(line),
    },
  };
}

describe("automatic storage lifecycle trigger", () => {
  it.each(["run", "open", "runs"] as const)(
    "applies built-in defaults with no config for the %s entry",
    async (entry) => {
      const cwd = await setupProject({ id: "each" }, `defaults-${entry}`);
      const oldTimestamp = new Date(NOW.getTime() - 10 * DAY_MS).toISOString();
      const deleteTimestamp = new Date(NOW.getTime() - 40 * DAY_MS).toISOString();
      await writeTerminalRun(cwd, "old-default", oldTimestamp);
      await writeTerminalRun(cwd, "old-delete-default", deleteTimestamp);
      await writeTerminalRun(cwd, "old-pinned-default", deleteTimestamp);
      await pinRun({
        runsRoot: join(cwd, ".trailstep", "runs"),
        runId: "old-pinned-default",
      });
      const { options, warnings } = runOptions(cwd, entry);

      const result = await runStorageLifecycleIfDue(options);

      expect(result.status).toBe("ran");
      expect(warnings).toEqual([]);
      const appliedKinds = result.applyResult?.applied.map((action) => action.action) ?? [];
      expect(appliedKinds).toContain("archive");
      expect(appliedKinds).toContain("delete-hot");
      await expect(stat(join(cwd, ".trailstep", "runs", "old-default"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        stat(join(cwd, ".trailstep", "runs", ".archive", "old-default.tar.gz")),
      ).resolves.toBeDefined();
      await expect(
        stat(join(cwd, ".trailstep", "runs", "old-delete-default")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        stat(join(cwd, ".trailstep", "runs", ".archive", "old-delete-default.tar.gz")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        stat(join(cwd, ".trailstep", "runs", "old-pinned-default")),
      ).resolves.toBeDefined();
      await expect(
        stat(join(cwd, ".trailstep", "runs", ".archive", "old-pinned-default.tar.gz")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readStorageLifecycleState(cwd)).resolves.toEqual({
        schemaVersion: 1,
        lastRunAt: NOW.toISOString(),
        lastEntry: entry,
        lastOutcome: "applied",
        failures: 0,
      });
      await expect(stat(trailstepStorageLifecycleLockPath(cwd))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("honors runOn filtering and config precedence/opt-outs", async ({ task }) => {
    const cwd = await setupProject(task, "run-on-precedence");
    const oldTimestamp = new Date(NOW.getTime() - 10 * DAY_MS).toISOString();

    await writeConfig(cwd, "project", { runOn: ["runs"] });
    await writeTerminalRun(cwd, "filtered-run", oldTimestamp);
    const filtered = await runStorageLifecycleIfDue(runOptions(cwd, "run").options);
    expect(filtered.status).toBe("skipped-entry");
    await expect(stat(join(cwd, ".trailstep", "runs", "filtered-run"))).resolves.toBeDefined();
    const runsEntry = await runStorageLifecycleIfDue(runOptions(cwd, "runs").options);
    expect(runsEntry.status).toBe("ran");
    await expect(stat(join(cwd, ".trailstep", "runs", "filtered-run"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const globalOff = await setupProject(task, "global-disabled");
    await writeConfig(globalOff, "global", { enabled: false });
    await writeTerminalRun(globalOff, "global-off-run", oldTimestamp);
    const disabled = await runStorageLifecycleIfDue(runOptions(globalOff, "run").options);
    expect(disabled.status).toBe("skipped-disabled");
    await expect(
      stat(join(globalOff, ".trailstep", "runs", "global-off-run")),
    ).resolves.toBeDefined();

    await writeConfig(globalOff, "project", {
      enabled: true,
      archiveAfter: "1d",
      deleteAfter: false,
    });
    const overridden = await runStorageLifecycleIfDue(
      runOptions(globalOff, "run", new Date(NOW.getTime() + 1000)).options,
    );
    expect(overridden.status).toBe("ran");
    await expect(
      stat(join(globalOff, ".trailstep", "runs", "global-off-run")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    const localOverride = await setupProject(task, "local-override");
    await writeConfig(localOverride, "project", {
      enabled: true,
      archiveAfter: "2d",
      deleteAfter: false,
    });
    await writeConfig(localOverride, "local", { archiveAfter: "1d", deleteAfter: false });
    await writeTerminalRun(
      localOverride,
      "local-overridden-run",
      new Date(NOW.getTime() - 1.5 * DAY_MS).toISOString(),
    );
    const localResult = await runStorageLifecycleIfDue(runOptions(localOverride, "run").options);
    expect(localResult.status).toBe("ran");
    expect(localResult.applyResult?.applied.some((action) => action.action === "archive")).toBe(
      true,
    );

    const optedOut = await setupProject(task, "per-field-false");
    await writeConfig(optedOut, "project", {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: false, deleteAfter: false },
    });
    await writeTerminalRun(optedOut, "kept-hot-run", oldTimestamp);
    const optOutResult = await runStorageLifecycleIfDue(runOptions(optedOut, "run").options);
    expect(optOutResult.status).toBe("ran");
    expect(optOutResult.applyResult?.applied.map((action) => action.action)).not.toContain(
      "archive",
    );
    expect(optOutResult.applyResult?.applied.map((action) => action.action)).not.toContain(
      "delete-hot",
    );
    await expect(stat(join(optedOut, ".trailstep", "runs", "kept-hot-run"))).resolves.toBeDefined();
  });

  it("throttles with default/custom durations, supports throttle:false, and treats malformed state as due", async ({
    task,
  }) => {
    const cwd = await setupProject(task, "throttle");
    const oldTimestamp = new Date(NOW.getTime() - 10 * DAY_MS).toISOString();
    await writeTerminalRun(cwd, "first-old", oldTimestamp);
    const first = await runStorageLifecycleIfDue(runOptions(cwd, "run", NOW).options);
    expect(first.status).toBe("ran");

    await writeTerminalRun(cwd, "second-old", oldTimestamp);
    const throttled = await runStorageLifecycleIfDue(
      runOptions(cwd, "run", new Date(NOW.getTime() + 30 * 60 * 1000)).options,
    );
    expect(throttled.status).toBe("throttled");
    await expect(stat(join(cwd, ".trailstep", "runs", "second-old"))).resolves.toBeDefined();

    const due = await runStorageLifecycleIfDue(
      runOptions(cwd, "run", new Date(NOW.getTime() + 61 * 60 * 1000)).options,
    );
    expect(due.status).toBe("ran");
    await expect(stat(join(cwd, ".trailstep", "runs", "second-old"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const custom = await setupProject(task, "throttle-custom");
    await writeConfig(custom, "project", { throttle: "15m" });
    await writeTerminalRun(custom, "custom-one", oldTimestamp);
    expect((await runStorageLifecycleIfDue(runOptions(custom, "run", NOW).options)).status).toBe(
      "ran",
    );
    await writeTerminalRun(custom, "custom-two", oldTimestamp);
    expect(
      (
        await runStorageLifecycleIfDue(
          runOptions(custom, "run", new Date(NOW.getTime() + 10 * 60 * 1000)).options,
        )
      ).status,
    ).toBe("throttled");
    expect(
      (
        await runStorageLifecycleIfDue(
          runOptions(custom, "run", new Date(NOW.getTime() + 16 * 60 * 1000)).options,
        )
      ).status,
    ).toBe("ran");

    const noThrottle = await setupProject(task, "throttle-false");
    await writeConfig(noThrottle, "project", { throttle: false });
    await writeTerminalRun(noThrottle, "no-throttle-one", oldTimestamp);
    expect(
      (await runStorageLifecycleIfDue(runOptions(noThrottle, "run", NOW).options)).status,
    ).toBe("ran");
    await writeTerminalRun(noThrottle, "no-throttle-two", oldTimestamp);
    expect(
      (
        await runStorageLifecycleIfDue(
          runOptions(noThrottle, "run", new Date(NOW.getTime() + 1000)).options,
        )
      ).status,
    ).toBe("ran");

    const malformed = await setupProject(task, "malformed-state");
    await writeFile(trailstepStorageLifecycleStatePath(malformed), "{not json\n", "utf8");
    await writeTerminalRun(malformed, "malformed-state-run", oldTimestamp);
    expect((await runStorageLifecycleIfDue(runOptions(malformed, "run").options)).status).toBe(
      "ran",
    );
  });

  it("skips contention on a live lock and recovers dead or malformed locks", async ({ task }) => {
    const cwd = await setupProject(task, "lock-live");
    const oldTimestamp = new Date(NOW.getTime() - 10 * DAY_MS).toISOString();
    await writeTerminalRun(cwd, "live-locked-run", oldTimestamp);
    await expect(
      writeStorageLifecycleLock(cwd, {
        pid: process.pid,
        startedAt: NOW.toISOString(),
        nonce: "live-owner",
      }),
    ).resolves.toBe(true);
    const locked = await runStorageLifecycleIfDue(runOptions(cwd, "run").options);
    expect(locked.status).toBe("locked");
    await expect(stat(join(cwd, ".trailstep", "runs", "live-locked-run"))).resolves.toBeDefined();
    await expect(readStorageLifecycleLock(cwd)).resolves.toMatchObject({ nonce: "live-owner" });

    const stale = await setupProject(task, "lock-stale");
    await writeTerminalRun(stale, "stale-locked-run", oldTimestamp);
    await writeStorageLifecycleLock(stale, {
      pid: 2_147_483_647,
      startedAt: NOW.toISOString(),
      nonce: "dead-owner",
    });
    const recovered = await runStorageLifecycleIfDue({
      ...runOptions(stale, "run").options,
      pidIsAlive: () => false,
    });
    expect(recovered.status).toBe("ran");
    await expect(stat(join(stale, ".trailstep", "runs", "stale-locked-run"))).rejects.toMatchObject(
      {
        code: "ENOENT",
      },
    );
    await expect(stat(trailstepStorageLifecycleLockPath(stale))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const malformed = await setupProject(task, "lock-malformed");
    await writeTerminalRun(malformed, "malformed-locked-run", oldTimestamp);
    await writeFile(trailstepStorageLifecycleLockPath(malformed), "{bad lock\n", "utf8");
    const malformedResult = await runStorageLifecycleIfDue(runOptions(malformed, "run").options);
    expect(malformedResult.status).toBe("ran");
    await expect(stat(trailstepStorageLifecycleLockPath(malformed))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("logs cleanup failures, records failure state, never throws, and throttles repeats", async ({
    task,
  }) => {
    const cwd = await setupProject(task, "failure-injection");
    await writeConfig(cwd, "project", {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: "1d", deleteAfter: false },
    });
    const badDir = join(cwd, ".trailstep", "tmp", "bad-entry");
    await mkdir(badDir, { recursive: true });
    await writeFile(join(badDir, "file.txt"), "data", "utf8");
    await symlink("file.txt", join(badDir, "link.txt"));
    const old = new Date(NOW.getTime() - 2 * DAY_MS);
    await utimes(badDir, old, old);

    const { options, warnings } = runOptions(cwd, "run");
    const result = await runStorageLifecycleIfDue(options);
    expect(result.status).toBe("ran");
    expect(result.applyResult?.failures).toHaveLength(1);
    expect(warnings.join("\n")).toContain("failed");
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
      schemaVersion: 1,
      lastEntry: "run",
      lastOutcome: "completed-with-failures",
      failures: 1,
    });

    const repeated = await runStorageLifecycleIfDue(
      runOptions(cwd, "run", new Date(NOW.getTime() + 30 * 60 * 1000)).options,
    );
    expect(repeated.status).toBe("throttled");
  });

  it("plans the same actions as the explicit core storage plan", async ({ task }) => {
    const cwd = await setupProject(task, "same-plan");
    await writeTerminalRun(cwd, "plan-old", new Date(NOW.getTime() - 10 * DAY_MS).toISOString());
    const tmpDir = join(cwd, ".trailstep", "tmp", "plan-tmp");
    await mkdir(tmpDir, { recursive: true });
    await writeFile(join(tmpDir, "file.txt"), "tmp", "utf8");
    const old = new Date(NOW.getTime() - 2 * DAY_MS);
    await utimes(tmpDir, old, old);
    await writeFile(join(cwd, ".trailstep", "stray-entry"), "stray", "utf8");
    await utimes(join(cwd, ".trailstep", "stray-entry"), old, old);

    const corePlan = await planStorageLifecycle({
      cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      policy: resolveStorageLifecyclePolicy(undefined),
      now: NOW,
    });
    const result = await runStorageLifecycleIfDue(runOptions(cwd, "run").options);

    const shape = (
      actions: readonly { action: string; runId?: string; target: string; path: string }[],
    ) => actions.map((action) => `${action.action}:${action.runId ?? action.target}`).sort();
    expect(shape(result.applyResult?.planned ?? [])).toEqual(shape(corePlan));
  });

  it("warns but still succeeds when durable state cannot be written", async ({ task }) => {
    const cwd = await setupProject(task, "state-write-failure");
    await writeTerminalRun(
      cwd,
      "state-write-failure-run",
      new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
    );
    await mkdir(trailstepStorageLifecycleStatePath(cwd), { recursive: true });
    const { options, warnings } = runOptions(cwd, "run");

    const result = await runStorageLifecycleIfDue(options);

    expect(result.status).toBe("ran");
    expect(warnings.join("\n")).toContain("could not record storage lifecycle state");
    await expect(
      stat(join(cwd, ".trailstep", "runs", "state-write-failure-run")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("keeps registered state/lock files unclaimed by a later sweep", async ({ task }) => {
    const cwd = await setupProject(task, "registered-state");
    await writeStorageLifecycleState(cwd, {
      schemaVersion: 1,
      lastRunAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
      lastEntry: "run",
      lastOutcome: "applied",
      failures: 0,
    });
    await writeTerminalRun(
      cwd,
      "registered-plan-run",
      new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
    );
    const result = await runStorageLifecycleIfDue(runOptions(cwd, "run").options);
    expect(result.status).toBe("ran");
    expect(result.applyResult?.planned.some((action) => action.action === "reclaim")).toBe(false);
    await expect(stat(trailstepStorageLifecycleStatePath(cwd))).resolves.toBeDefined();
  });
});
