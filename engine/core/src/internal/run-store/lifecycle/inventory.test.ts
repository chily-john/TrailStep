import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../test/fixtures/isolated.test-support.js";
import { writeFinishingRun } from "../../../../test/fixtures/lifecycle.test-support.js";
import { branchStatePath, branchStatesDirPath, runStatePath } from "../artifacts/artifacts.js";
import { collectStorageLifecycleRunInventory } from "./inventory.js";

const TEST_ROOT = tmpDir("trailstep-storage-inventory-tests-");
const POSIX = process.platform !== "win32";
const CAN_CHMOD = POSIX && process.getuid?.() !== 0;

async function writeRunEvents(
  runsRoot: string,
  runId: string,
  events: readonly Record<string, unknown>[],
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
}

function startedEvent(
  runId: string,
  options: { readonly runName?: string; readonly padding?: string } = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (options.runName !== undefined) {
    payload.runName = options.runName;
  }
  if (options.padding !== undefined) {
    payload.padding = options.padding;
  }
  return {
    id: `${runId}-started`,
    runId,
    workflowId: "workflow-a",
    type: "workflow.started",
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload,
  };
}

function completedEvent(runId: string): Record<string, unknown> {
  return {
    id: `${runId}-completed`,
    runId,
    workflowId: "workflow-a",
    type: "workflow.completed",
    timestamp: "2026-01-01T00:01:00.000Z",
    schemaVersion: "v0",
    payload: {},
  };
}

function archiveManifest(runId: string, pinned?: boolean): string {
  return `${JSON.stringify({
    schemaVersion: 2,
    payloadFormat: "tar.gz",
    runId,
    archivedAt: "2026-01-02T00:00:00.000Z",
    ...(pinned === undefined ? {} : { pinned }),
  })}\n`;
}

describe("storage lifecycle run inventory", () => {
  it("exposes the branch/state path helpers through the artifacts front door", () => {
    const runDir = "/tmp/trailstep-run";
    expect(runStatePath(runDir)).toBe(join(runDir, "state.json"));
    expect(branchStatesDirPath(runDir)).toBe(join(runDir, "branches"));
    expect(branchStatePath(runDir, "branch-1")).toBe(
      join(runDir, "branches", "branch-1.state.json"),
    );
  });

  it("maps hot eligibility, bounded runName and branch states without reading state docs", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "run-b", [
      startedEvent("run-b", { runName: "Readable Run" }),
      completedEvent("run-b"),
    ]);
    await mkdir(join(runsRoot, "run-b", "branches"), { recursive: true });
    await writeFile(join(runsRoot, "run-b", "branches", "z.state.json"), "{}\n", "utf8");
    await writeFile(join(runsRoot, "run-b", "branches", "a.state.json"), "{}\n", "utf8");
    await writeFile(join(runsRoot, "run-b", "branches", "ignored.json"), "{}\n", "utf8");
    await mkdir(join(runsRoot, "run-b", "branches", "subdir.state.json"));
    await writeRunEvents(runsRoot, "run-a", [startedEvent("run-a")]);

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.schemaVersion).toBe(1);
    expect(inventory.complete).toBe(true);
    expect(inventory.entries.map((entry) => entry.runId)).toEqual(["run-a", "run-b"]);

    const runA = inventory.entries[0];
    expect(runA).toMatchObject({
      runId: "run-a",
      archived: false,
      runDir: join(runsRoot, "run-a"),
      statePath: join(runsRoot, "run-a", "state.json"),
      branchStatePaths: [],
      eligibility: {
        eligible: false,
        source: "hot-run",
        code: "terminal-missing",
        eventRead: "complete",
        lock: "missing",
      },
    });
    expect(runA).not.toHaveProperty("runName");

    const runB = inventory.entries[1];
    expect(runB).toMatchObject({
      runId: "run-b",
      runName: "Readable Run",
      archived: false,
      statePath: join(runsRoot, "run-b", "state.json"),
      branchStatePaths: [
        join(runsRoot, "run-b", "branches", "a.state.json"),
        join(runsRoot, "run-b", "branches", "z.state.json"),
      ],
      eligibility: {
        eligible: true,
        source: "hot-run",
        code: "eligible",
        terminalState: "completed",
      },
    });
  });

  it("uses strict eligibility rather than a terminal track snapshot", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeFinishingRun(runsRoot, "finishing", "workflow-a", 999_999_999);

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.entries).toHaveLength(1);
    expect(inventory.entries[0]?.eligibility).toMatchObject({
      eligible: false,
      source: "hot-run",
      code: "terminal-missing",
      eventRead: "complete",
    });
  });

  it("maps archive manifests, pins and corrupt archives without hot paths", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    const archiveDir = join(runsRoot, ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(join(archiveDir, "archived-ok.manifest.json"), archiveManifest("archived-ok"));
    await writeFile(
      join(archiveDir, "archived-pinned.manifest.json"),
      archiveManifest("archived-pinned", true),
    );
    await writeFile(join(archiveDir, "broken.manifest.json"), "{not json\n", "utf8");

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(true);
    expect(inventory.warnings).toEqual([
      expect.stringContaining("Could not read archived manifest broken.manifest.json"),
    ]);
    const byRunId = new Map(inventory.entries.map((entry) => [entry.runId, entry]));
    expect(byRunId.get("archived-ok")).toMatchObject({
      runId: "archived-ok",
      archived: true,
      eligibility: {
        eligible: true,
        source: "archive",
        code: "eligible",
      },
    });
    expect(byRunId.get("archived-pinned")).toMatchObject({
      runId: "archived-pinned",
      archived: true,
      eligibility: {
        eligible: false,
        source: "archive",
        code: "archive-pinned",
      },
    });
    expect(byRunId.get("broken")).toMatchObject({
      runId: "broken",
      archived: true,
      eligibility: {
        eligible: false,
        source: "archive",
        code: "archive-invalid",
      },
    });
    for (const archiveEntry of Object.values(Object.fromEntries(byRunId))) {
      if (!archiveEntry.archived) {
        continue;
      }
      expect(archiveEntry).not.toHaveProperty("runName");
      expect(archiveEntry).not.toHaveProperty("runDir");
      expect(archiveEntry).not.toHaveProperty("statePath");
      expect(archiveEntry).not.toHaveProperty("branchStatePaths");
    }
  });

  it("treats missing runs and branches directories as complete empty scans", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");

    const missing = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });
    expect(missing).toEqual({ schemaVersion: 1, complete: true, entries: [] });

    await writeRunEvents(runsRoot, "no-branches", [startedEvent("no-branches")]);
    const noBranches = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });
    expect(noBranches.complete).toBe(true);
    expect(noBranches.entries[0]?.branchStatePaths).toEqual([]);
  });

  it("reports a non-ENOENT runs root read error as incomplete instead of throwing", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await mkdir(join(root, ".trailstep"), { recursive: true });
    await writeFile(runsRoot, "not a directory\n", "utf8");

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(false);
    expect(inventory.entries).toEqual([]);
    expect(inventory.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining(`Runs root ${runsRoot} could not be read`)]),
    );
  });

  it.skipIf(!CAN_CHMOD)(
    "reports non-ENOENT branches inspection and read errors as incomplete",
    async ({ task }) => {
      const root = join(TEST_ROOT, task.id);
      await rm(root, { recursive: true, force: true });
      const runsRoot = join(root, ".trailstep", "runs");
      await writeRunEvents(runsRoot, "denied-branches", [startedEvent("denied-branches")]);
      const branchesDir = join(runsRoot, "denied-branches", "branches");
      await mkdir(branchesDir, { recursive: true });
      await writeFile(join(branchesDir, "hidden.state.json"), "{}\n", "utf8");
      await writeRunEvents(runsRoot, "denied-run", [startedEvent("denied-run")]);
      const deniedRunDir = join(runsRoot, "denied-run");
      await chmod(branchesDir, 0o000);
      await chmod(deniedRunDir, 0o000);
      try {
        const inventory = await collectStorageLifecycleRunInventory({
          runsRoot,
          trailstepRoot: join(root, ".trailstep"),
        });

        expect(inventory.complete).toBe(false);
        expect(inventory.warnings).toEqual(
          expect.arrayContaining([
            expect.stringContaining("Branches directory for run denied-branches could not be read"),
            expect.stringContaining("Branches path for run denied-run could not be inspected"),
          ]),
        );
        const byRunId = new Map(inventory.entries.map((entry) => [entry.runId, entry]));
        expect(byRunId.get("denied-branches")?.branchStatePaths).toEqual([]);
        expect(byRunId.get("denied-run")?.branchStatePaths).toEqual([]);
      } finally {
        await chmod(branchesDir, 0o755);
        await chmod(deniedRunDir, 0o755);
      }
    },
  );

  it("marks unidentifiable archive entries incomplete with warnings instead of dropping them", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    const archiveDir = join(runsRoot, ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(join(archiveDir, "archived-ok.manifest.json"), archiveManifest("archived-ok"));
    await writeFile(join(archiveDir, ".manifest.json"), archiveManifest("nameless"));

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(false);
    expect(inventory.entries.map((entry) => [entry.runId, entry.archived])).toEqual([
      ["archived-ok", true],
    ]);
    expect(inventory.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Could not read archived manifest .manifest.json"),
        expect.stringContaining("Archived manifest .manifest.json does not identify a run"),
      ]),
    );
  });

  it("marks an unidentifiable archive container problem incomplete", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await mkdir(runsRoot, { recursive: true });
    await writeFile(join(runsRoot, ".archive"), "not a directory\n", "utf8");

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(false);
    expect(inventory.entries).toEqual([]);
    expect(inventory.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("archive directory is unsafe"),
        expect.stringContaining("does not identify a run"),
      ]),
    );
  });

  it("keys a manifest with a missing runId field by its derived file-name runId", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    const archiveDir = join(runsRoot, ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(
      join(archiveDir, "missing-run-id.manifest.json"),
      `${JSON.stringify({ schemaVersion: 2, payloadFormat: "tar.gz" })}\n`,
      "utf8",
    );

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(true);
    expect(inventory.entries).toEqual([
      expect.objectContaining({
        runId: "missing-run-id",
        archived: true,
        eligibility: expect.objectContaining({
          eligible: false,
          source: "archive",
          code: "archive-invalid",
        }),
      }),
    ]);
    expect(inventory.warnings).toEqual([
      expect.stringContaining("Could not read archived manifest missing-run-id.manifest.json"),
    ]);
  });

  it("skips non-directory and reserved runs-root entries without failing completeness", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "real-run", [startedEvent("real-run")]);
    await writeFile(join(runsRoot, "loose-file"), "not a run\n", "utf8");
    await mkdir(join(runsRoot, ".staging", "phantom"), { recursive: true });
    await mkdir(join(root, "outside-run"), { recursive: true });
    await symlink(join(root, "outside-run"), join(runsRoot, "linked-run"));

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(true);
    expect(inventory.entries.map((entry) => entry.runId)).toEqual(["real-run"]);
  });

  it("fails closed on a non-directory or symlinked branches path", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "file-branches", [startedEvent("file-branches")]);
    await writeFile(join(runsRoot, "file-branches", "branches"), "not a dir\n", "utf8");
    await writeRunEvents(runsRoot, "symlink-branches", [startedEvent("symlink-branches")]);
    const target = join(root, "branch-target");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "hidden.state.json"), "{}\n", "utf8");
    await symlink(target, join(runsRoot, "symlink-branches", "branches"));

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(false);
    expect(inventory.warnings).toEqual([
      expect.stringContaining("Branches path for run file-branches is not a regular directory"),
      expect.stringContaining("Branches path for run symlink-branches is not a regular directory"),
    ]);
    for (const entry of inventory.entries) {
      expect(entry.branchStatePaths).toEqual([]);
    }
  });

  it("enforces entry, branch-path and deadline caps with incomplete warnings", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "run-a", [startedEvent("run-a")]);
    await writeRunEvents(runsRoot, "run-b", [startedEvent("run-b")]);
    await mkdir(join(runsRoot, "run-a", "branches"), { recursive: true });
    await writeFile(join(runsRoot, "run-a", "branches", "a.state.json"), "{}\n", "utf8");
    await writeFile(join(runsRoot, "run-a", "branches", "b.state.json"), "{}\n", "utf8");

    const entryCap = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
      maxEntries: 1,
    });
    expect(entryCap.complete).toBe(false);
    expect(entryCap.entries).toHaveLength(1);
    expect(entryCap.warnings).toEqual([expect.stringContaining("1-entry cap")]);

    const branchCap = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
      maxBranchStatePaths: 1,
    });
    expect(branchCap.complete).toBe(false);
    expect(branchCap.entries[0]?.branchStatePaths).toHaveLength(1);
    expect(branchCap.warnings).toEqual([expect.stringContaining("branch state files")]);

    const deadline = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
      deadlineMs: 0,
    });
    expect(deadline.complete).toBe(false);
    expect(deadline.entries).toEqual([]);
    expect(deadline.warnings).toEqual([expect.stringContaining("deadline")]);
  });

  it("reads runName only from the bounded first started event and omits truncated heads", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "huge-start", [
      startedEvent("huge-start", { runName: "Too Far", padding: "x".repeat(70 * 1024) }),
    ]);
    await writeRunEvents(runsRoot, "unreadable-start", [startedEvent("unreadable-start")]);
    await rm(join(runsRoot, "unreadable-start", "events.jsonl"));
    await mkdir(join(runsRoot, "unreadable-start", "events.jsonl"));
    await writeRunEvents(runsRoot, "not-started", [
      {
        ...startedEvent("not-started", { runName: "Ignored" }),
        type: "step.started",
      },
    ]);
    await writeRunEvents(runsRoot, "empty-runname", [
      startedEvent("empty-runname", { runName: "" }),
    ]);

    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(true);
    const byRunId = new Map(inventory.entries.map((entry) => [entry.runId, entry]));
    expect(byRunId.get("huge-start")).not.toHaveProperty("runName");
    expect(byRunId.get("unreadable-start")).not.toHaveProperty("runName");
    expect(byRunId.get("not-started")).not.toHaveProperty("runName");
    expect(byRunId.get("empty-runname")).not.toHaveProperty("runName");
    expect(inventory.warnings).toEqual([
      expect.stringContaining("Run unreadable-start events head could not be read"),
    ]);
  });

  it("keeps duplicate runName entries as separate inventory entries", async ({ task }) => {
    const root = join(TEST_ROOT, task.id);
    await rm(root, { recursive: true, force: true });
    const runsRoot = join(root, ".trailstep", "runs");
    await writeRunEvents(runsRoot, "run-one", [
      startedEvent("run-one", { runName: "Shared Name" }),
      completedEvent("run-one"),
    ]);
    await writeRunEvents(runsRoot, "run-two", [
      startedEvent("run-two", { runName: "Shared Name" }),
      completedEvent("run-two"),
    ]);
    const inventory = await collectStorageLifecycleRunInventory({
      runsRoot,
      trailstepRoot: join(root, ".trailstep"),
    });

    expect(inventory.complete).toBe(true);
    expect(inventory.entries.map((entry) => [entry.runId, entry.runName])).toEqual([
      ["run-one", "Shared Name"],
      ["run-two", "Shared Name"],
    ]);
  });
});
