import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import {
  gunzipAsync,
  writeLegacyArchiveWithoutTrack,
  writeTerminalRun,
  writeTrackArtifacts,
} from "../../../../test/fixtures/lifecycle.test-support.js";
import { readRunEvents } from "../artifacts/artifacts.js";
import { classifyRunState } from "../summaries/summaries.js";
import { readArchiveManifest, readArchiveManifests } from "./archive.js";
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

  it("rejects an unsupported archive manifest version through the lifecycle reader", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      join(runsRoot, ".archive", "versioned-run.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 2,
        runId: "versioned-run",
        archivedAt: "2026-01-02T00:00:00.000Z",
        sourceRunDir: join(runsRoot, "versioned-run"),
      })}\n`,
      "utf8",
    );

    const scan = await readArchiveManifests(runsRoot);
    expect(scan.manifests).toEqual([]);
    expect(scan.problems[0]).toMatchObject({
      entry: "versioned-run.manifest.json",
      code: "unsupported-schema-version",
    });

    const single = await readArchiveManifest(runsRoot, "versioned-run");
    expect(single.manifest).toBeUndefined();
    expect(single.problem).toMatchObject({ code: "unsupported-schema-version" });
    expect(single.problem?.message).toMatch(/unsupported schemaVersion/u);
  });

  it("flags an archive manifest whose runId disagrees with its file name", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      join(runsRoot, ".archive", "expected-run.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        runId: "other-run",
        archivedAt: "2026-01-02T00:00:00.000Z",
        sourceRunDir: join(runsRoot, "other-run"),
      })}\n`,
      "utf8",
    );

    const scan = await readArchiveManifests(runsRoot);
    expect(scan.manifests).toEqual([]);
    expect(scan.problems[0]).toMatchObject({
      entry: "expected-run.manifest.json",
      code: "run-id-mismatch",
    });
    expect(scan.problems[0]?.message).toMatch(/does not match its file name/u);

    const single = await readArchiveManifest(runsRoot, "expected-run");
    expect(single.manifest).toBeDefined();
    expect(single.problem).toMatchObject({ code: "run-id-mismatch" });
    await expect(deleteRun({ runsRoot, runId: "expected-run" })).rejects.toThrow(
      /does not match its file name/u,
    );
  });

  it("rolls back a failed restore and succeeds on retry without losing the archive (HS3-5)", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "restore-retry", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeFile(join(runsRoot, "restore-retry", "artifact.txt"), "hello", "utf8");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });
    const payloadPath = join(runsRoot, ".archive", "restore-retry.json.gz");
    const manifestPath = join(runsRoot, ".archive", "restore-retry.manifest.json");
    const payloadBefore = await readFile(payloadPath);
    const manifestBefore = await readFile(manifestPath);

    let fileWrites = 0;
    let injected = false;
    await expect(
      restoreArchivedRun({
        runsRoot,
        runId: "restore-retry",
        writeRestoreFile: async (target, data) => {
          fileWrites += 1;
          if (!injected && fileWrites === 2) {
            injected = true;
            throw new Error("injected mid-restore failure");
          }
          await writeFile(target, data);
        },
      }),
    ).rejects.toThrow("injected mid-restore failure");
    expect(injected).toBe(true);

    await expect(stat(join(runsRoot, "restore-retry"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFile(payloadPath)).equals(payloadBefore)).toBe(true);
    expect((await readFile(manifestPath)).equals(manifestBefore)).toBe(true);

    await restoreArchivedRun({ runsRoot, runId: "restore-retry" });
    await expect(readFile(join(runsRoot, "restore-retry", "artifact.txt"), "utf8")).resolves.toBe(
      "hello",
    );
    await expect(stat(payloadPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(manifestPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the archive manifest parser and path literals single-homed (PS-R6)", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const pathsSource = await readFile(join(here, "../artifacts/paths.ts"), "utf8");
    const lifecyclePathsSource = await readFile(join(here, "paths.ts"), "utf8");
    const archiveSource = await readFile(join(here, "archive.ts"), "utf8");
    const evidenceArchiveSource = await readFile(
      join(here, "../../evidence/archive/archive.ts"),
      "utf8",
    );
    const summariesSource = await readFile(join(here, "../summaries/run-summaries.ts"), "utf8");
    const reservedSource = await readFile(join(here, "../run-identifier.ts"), "utf8");
    const createDirectorySource = await readFile(
      join(here, "../artifacts/create-run-directory.ts"),
      "utf8",
    );
    const trailstepSource = await readFile(
      join(here, "../../../contracts/trailstep/trailstep.ts"),
      "utf8",
    );

    expect(pathsSource).toContain("export function parseArchiveManifest");
    expect(pathsSource).toContain("export const ARCHIVE_MANIFEST_SCHEMA_VERSION = 1");
    expect(pathsSource).toContain("export function archiveManifestPath");
    expect(pathsSource).toContain("export function archivePayloadPath");
    expect(pathsSource).toContain("export function storageArchiveDir");
    expect(trailstepSource).toContain('RUNS_ARCHIVE_DIR_NAME = ".archive"');

    for (const source of [
      archiveSource,
      lifecyclePathsSource,
      evidenceArchiveSource,
      summariesSource,
    ]) {
      expect(source).not.toMatch(/\.manifest\.json/u);
      expect(source).not.toMatch(/["']\.archive\/?["']/u);
      expect(source).not.toMatch(/function parseArchiveManifest\b/u);
    }
    expect(evidenceArchiveSource).not.toContain("ARCHIVE_DIR");
    expect(evidenceArchiveSource).not.toMatch(/JSON\.parse/u);
    expect(summariesSource).not.toMatch(/JSON\.parse/u);
    expect(reservedSource).not.toMatch(/["']\.archive\/?["']/u);
    expect(createDirectorySource).not.toMatch(/["']\.archive\/?["']/u);
  });
});
