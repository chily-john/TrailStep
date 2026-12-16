import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  gunzipAsync,
  writeLegacyArchiveWithoutTrack,
  writeTerminalRun,
  writeTrackArtifacts,
} from "../../../../test/fixtures/lifecycle.test-support.js";
import { readRunEvents } from "../artifacts/artifacts.js";
import { classifyRunState } from "../summaries/summaries.js";
import { readArchiveManifest } from "./archive.js";
import { applyStorageLifecycle, archiveRun, deleteRun, restoreArchivedRun } from "./lifecycle.js";

describe("storage archive and restore", () => {
  it("restores archived run files explicitly and removes archive copies", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "restore-me", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeFile(join(runsRoot, "restore-me", "artifact.txt"), "hello", "utf8");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    await restoreArchivedRun({ runsRoot, runId: "restore-me" });

    await expect(readFile(join(runsRoot, "restore-me", "artifact.txt"), "utf8")).resolves.toBe(
      "hello",
    );
    await expect(stat(join(runsRoot, ".archive", "restore-me.json.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(join(runsRoot, ".archive", "restore-me.manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("restores a legacy archive without a track as stale, never as a fresh run", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeLegacyArchiveWithoutTrack(runsRoot, "legacy-no-track", {
      runId: "legacy-no-track",
      workflowId: "workflow-a",
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
    });

    await restoreArchivedRun({ runsRoot, runId: "legacy-no-track" });

    const runDir = join(runsRoot, "legacy-no-track");
    const classification = await classifyRunState({
      runDir,
      events: await readRunEvents(runDir),
    });
    expect(classification.state).toBe("stale");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
    await expect(stat(join(runsRoot, "legacy-no-track", "track.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("refuses to restore over an existing hot run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "restore-conflict", "workflow-a", "2026-01-01T00:00:00.000Z");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });
    await writeTerminalRun(runsRoot, "restore-conflict", "workflow-a", "2026-01-04T00:00:00.000Z");

    await expect(restoreArchivedRun({ runsRoot, runId: "restore-conflict" })).rejects.toThrow(
      "already exists in hot storage",
    );
  });

  it("archives, restores, and deletes tracked run artifacts as one cleanup unit", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "tracked-run", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTrackArtifacts(runsRoot, "tracked-run");

    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    await expect(stat(join(runsRoot, "tracked-run"))).rejects.toMatchObject({ code: "ENOENT" });
    const archivedPayload = JSON.parse(
      String(await gunzipAsync(await readFile(join(runsRoot, ".archive", "tracked-run.json.gz")))),
    ) as { readonly files: readonly { readonly path: string }[] };
    expect(archivedPayload.files.map((file) => file.path).sort()).toEqual([
      "branches/branch-1.json",
      "branches/branch-1.state.json",
      "events.jsonl",
      "global-state.json",
      "steps/0001-branch-step/document-1.md",
      "track.json",
    ]);

    await restoreArchivedRun({ runsRoot, runId: "tracked-run" });
    await expect(readFile(join(runsRoot, "tracked-run", "track.json"), "utf8")).resolves.toBe(
      '{"status":"completed"}\n',
    );
    await expect(
      readFile(join(runsRoot, "tracked-run", "branches", "branch-1.json"), "utf8"),
    ).resolves.toBe('{"branchId":"branch-1","status":"done"}\n');
    await expect(
      readFile(join(runsRoot, "tracked-run", "branches", "branch-1.state.json"), "utf8"),
    ).resolves.toBe('{"claimed":true}\n');
    await expect(
      readFile(join(runsRoot, "tracked-run", "global-state.json"), "utf8"),
    ).resolves.toBe('{"counter":1}\n');

    await deleteRun({ runsRoot, runId: "tracked-run" });
    await expect(stat(join(runsRoot, "tracked-run"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, "tracked-run", "branches"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("does not remove the hot directory when reading an archive payload fails", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "payload-failure", "workflow-a", "2026-01-01T00:00:00.000Z");

    await expect(
      archiveRun({
        runsRoot,
        runId: "payload-failure",
        readPayload: async () => {
          throw new Error("injected payload read failure");
        },
      }),
    ).rejects.toThrow("injected payload read failure");

    await expect(stat(join(runsRoot, "payload-failure"))).resolves.toBeDefined();
    await expect(stat(join(runsRoot, ".archive", "payload-failure.json.gz"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
  });

  it("writes archive payload and manifest atomically without leaving temporary files", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "atomic-write", "workflow-a", "2026-01-01T00:00:00.000Z");

    await archiveRun({
      runsRoot,
      runId: "atomic-write",
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    const entries = await readdir(join(runsRoot, ".archive"));
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    expect(entries.sort()).toEqual(["atomic-write.json.gz", "atomic-write.manifest.json"]);
  });

  it("removes its temporary manifest file and preserves the hot run when the rename fails", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "rename-failure", "workflow-a", "2026-01-01T00:00:00.000Z");
    await mkdir(join(runsRoot, ".archive", "rename-failure.manifest.json"), { recursive: true });

    await expect(
      archiveRun({ runsRoot, runId: "rename-failure", now: new Date("2026-01-03T00:00:00.000Z") }),
    ).rejects.toThrow();

    const entries = await readdir(join(runsRoot, ".archive"));
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
    await expect(stat(join(runsRoot, "rename-failure"))).resolves.toBeDefined();
    const read = await readArchiveManifest(runsRoot, "rename-failure");
    expect(read.manifest).toBeUndefined();
    expect(read.problem?.message).toMatch(/could not be read/u);
  });
});
