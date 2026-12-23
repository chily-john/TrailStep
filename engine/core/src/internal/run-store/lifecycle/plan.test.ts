import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  writeActiveRun,
  writeTerminalRun,
} from "../../../../test/fixtures/lifecycle.test-support.js";
import { listRunSummaries } from "../summaries/summaries.js";
import {
  applyStorageLifecycle,
  DEFAULT_STORAGE_LIFECYCLE_CONFIG,
  pinRun,
  planStorageLifecycle,
  readStorageLifecycleStatus,
  resolveStorageLifecyclePolicy,
} from "./lifecycle.js";
import { readArchiveManifests } from "./storage/storage.js";

describe("storage lifecycle planning", () => {
  it("does nothing when lifecycle is disabled", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "old-run", "workflow-a", "2026-01-01T00:00:00.000Z");

    await expect(
      planStorageLifecycle({
        cwd,
        runsRoot,
        policy: { enabled: false, archiveAfterDays: 7, deleteAfterDays: 30 },
        now: new Date("2026-02-01T00:00:00.000Z"),
      }),
    ).resolves.toEqual([]);
  });

  it("lets workflow false overrides disable default archive and delete actions", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "keep-hot", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "delete-hot", "workflow-b", "2026-01-01T00:00:00.000Z");

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: {
        enabled: true,
        archiveAfterDays: 7,
        deleteAfterDays: 30,
        workflows: {
          "workflow-a": { archiveAfterDays: false, deleteAfterDays: false },
        },
      },
      now: new Date("2026-02-01T00:00:00.000Z"),
    });

    expect(actions.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "delete-hot:delete-hot",
    ]);
  });

  it("archives terminal runs, skips active and pinned runs, and keeps archived runs visible", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "old-terminal", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeActiveRun(runsRoot, "old-active", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "old-pinned", "workflow-a", "2026-01-01T00:00:00.000Z");
    await pinRun({ runsRoot, runId: "old-pinned" });

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 7, deleteAfterDays: 30 },
      now: new Date("2026-01-10T00:00:00.000Z"),
    });

    expect(result.applied.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "archive:old-terminal",
    ]);
    await expect(stat(join(runsRoot, "old-terminal"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(runsRoot, ".archive", "old-terminal.manifest.json"), "utf8"),
    ).resolves.toContain('"runId": "old-terminal"');

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries.map((summary) => `${summary.runId}:${summary.status}`)).toContain(
      "old-terminal:archived",
    );
    // A started-only trail with no live lock is not evidence of a live run, so
    // the summary projects the classifier's stale instead of assuming active.
    expect(summaries.map((summary) => `${summary.runId}:${summary.status}`)).toContain(
      "old-active:stale",
    );
    expect(summaries.map((summary) => `${summary.runId}:${summary.status}`)).toContain(
      "old-pinned:completed",
    );
  });

  it("ignores staging infrastructure in lifecycle status and plan scans", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "old-terminal", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(
      runsRoot,
      join(".staging", "phantom"),
      "workflow-a",
      "2026-01-01T00:00:00.000Z",
    );

    await expect(readStorageLifecycleStatus({ cwd, runsRoot })).resolves.toMatchObject({
      hotRuns: 1,
      archivedRuns: 0,
    });

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1, deleteAfterDays: 30 },
      now: new Date("2026-01-10T00:00:00.000Z"),
    });
    expect(actions.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "archive:old-terminal",
    ]);
  });

  it("skips a corrupt archive manifest with a report instead of failing status and plan", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "old-terminal", "workflow-a", "2026-01-01T00:00:00.000Z");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });
    await writeFile(join(runsRoot, ".archive", "broken.manifest.json"), "{not json\n", "utf8");

    const scan = await readArchiveManifests(runsRoot);
    expect(scan.manifests.map((manifest) => manifest.runId)).toEqual(["old-terminal"]);
    expect(scan.problems).toHaveLength(1);
    expect(scan.problems[0]?.entry).toBe("broken.manifest.json");
    expect(scan.problems[0]?.message).toMatch(/not valid JSON/u);

    const status = await readStorageLifecycleStatus({ cwd, runsRoot });
    expect(status.archivedRuns).toBe(1);
    expect(status.warnings).toEqual([
      expect.stringContaining("Could not read archived manifest broken.manifest.json"),
    ]);

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1, deleteAfterDays: 1 },
      now: new Date("2026-01-10T00:00:00.000Z"),
    });
    expect(actions.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "delete-archive:old-terminal",
    ]);
  });

  it("pins the built-in storage lifecycle defaults", () => {
    expect(DEFAULT_STORAGE_LIFECYCLE_CONFIG).toEqual({
      enabled: true,
      archiveAfter: "7d",
      deleteAfter: "30d",
      tmp: { archiveAfter: "1d", deleteAfter: "2d" },
      runOn: ["run", "open", "runs"],
      throttle: "1h",
    });
    expect(resolveStorageLifecyclePolicy(undefined)).toEqual({
      enabled: true,
      archiveAfterDays: 7,
      deleteAfterDays: 30,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
      runOnEntries: ["run", "open", "runs"],
      throttleMs: 3_600_000,
      workflows: {},
    });
  });

  it("resolves raw config overrides, false opt-outs, and workflow retention", () => {
    expect(
      resolveStorageLifecyclePolicy({
        enabled: false,
        archiveAfter: "12h",
        deleteAfter: false,
        tmp: { archiveAfter: false, deleteAfter: "4d" },
        runOn: ["run", "runs"],
        throttle: false,
        workflows: {
          review: { archiveAfter: "2d", deleteAfter: false },
        },
      }),
    ).toEqual({
      enabled: false,
      archiveAfterDays: 0.5,
      deleteAfterDays: false,
      tmpRetention: { archiveAfterDays: false, deleteAfterDays: 4 },
      runOnEntries: ["run", "runs"],
      throttleMs: false,
      workflows: {
        review: { archiveAfterDays: 2, deleteAfterDays: false },
      },
    });

    expect(
      resolveStorageLifecyclePolicy({ workflows: { review: { archiveAfter: "2d" } } }).workflows,
    ).toEqual({ review: { archiveAfterDays: 2 } });
  });

  it("applies built-in defaults when policy is omitted and honors explicit opt-out", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "default-archive", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "default-delete", "workflow-a", "2025-11-01T00:00:00.000Z");
    const now = new Date("2026-01-10T00:00:00.000Z");

    await expect(readStorageLifecycleStatus({ cwd, runsRoot })).resolves.toMatchObject({
      enabled: true,
    });

    const planned = await planStorageLifecycle({ cwd, runsRoot, now });
    expect(planned.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "archive:default-archive",
      "delete-hot:default-delete",
    ]);

    await expect(
      planStorageLifecycle({ cwd, runsRoot, now, policy: { enabled: false } }),
    ).resolves.toEqual([]);
    await expect(
      readStorageLifecycleStatus({ cwd, runsRoot, policy: { enabled: false } }),
    ).resolves.toMatchObject({ enabled: false });

    const archiveOnly = await planStorageLifecycle({
      cwd,
      runsRoot,
      now,
      policy: { deleteAfterDays: false },
    });
    expect(archiveOnly.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "archive:default-archive",
      "archive:default-delete",
    ]);

    const applied = await applyStorageLifecycle({ cwd, runsRoot, now });
    expect(applied.applied.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "archive:default-archive",
      "delete-hot:default-delete",
    ]);
  });
});
