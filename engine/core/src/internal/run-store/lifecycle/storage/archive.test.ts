import { execFile } from "node:child_process";
import { link, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import { list as listTarEntries } from "tar";
import { describe, expect, it } from "vitest";
import {
  writeTerminalRun,
  writeTrackArtifacts,
} from "../../../../../test/fixtures/lifecycle.test-support.js";
import { readRunEvents } from "../../artifacts/artifacts.js";
import { classifyRunState } from "../../summaries/summaries.js";
import { applyStorageLifecycle, archiveRun, deleteRun, restoreArchivedRun } from "../lifecycle.js";
import { readArchiveManifest, readArchiveManifests } from "./storage.js";

const execFileAsync = promisify(execFile);

async function listPayloadEntries(payloadPath: string): Promise<string[]> {
  const entries: string[] = [];
  await listTarEntries({
    file: payloadPath,
    onReadEntry: (entry) => entries.push(entry.path),
  });
  return entries.sort();
}

function tarHeader(options: {
  readonly path: string;
  readonly type: string;
  readonly size?: number;
  readonly linkpath?: string;
}): Buffer {
  const header = Buffer.alloc(512);
  header.write(options.path, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  const size = options.size ?? 0;
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write(
    `${Math.floor(Date.now() / 1000)
      .toString(8)
      .padStart(11, "0")}\0`,
    136,
    12,
    "ascii",
  );
  header.write("        ", 148, 8, "ascii");
  header.write(options.type, 156, 1, "ascii");
  if (options.linkpath !== undefined) {
    header.write(options.linkpath, 157, 100, "utf8");
  }
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

interface CraftedEntry {
  readonly path: string;
  readonly type: string;
  readonly size?: number;
  readonly linkpath?: string;
  readonly content?: Buffer;
}

function craftedTar(entries: readonly CraftedEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = entry.content ?? Buffer.alloc(entry.size ?? 0);
    blocks.push(tarHeader({ ...entry, size: content.length }));
    if (content.length > 0) {
      blocks.push(content);
      const remainder = content.length % 512;
      if (remainder !== 0) {
        blocks.push(Buffer.alloc(512 - remainder));
      }
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

async function writeCraftedArchive(
  runsRoot: string,
  runId: string,
  entries: readonly CraftedEntry[],
): Promise<{ readonly payloadPath: string; readonly manifestPath: string }> {
  const archiveDir = join(runsRoot, ".archive");
  await mkdir(archiveDir, { recursive: true });
  const payloadPath = join(archiveDir, `${runId}.tar.gz`);
  const manifestPath = join(archiveDir, `${runId}.manifest.json`);
  await writeFile(payloadPath, gzipSync(craftedTar(entries)));
  await writeFile(
    manifestPath,
    `${JSON.stringify({
      schemaVersion: 2,
      payloadFormat: "tar.gz",
      runId,
      archivedAt: "2026-01-02T00:00:00.000Z",
      sourceRunDir: join(runsRoot, runId),
    })}\n`,
    "utf8",
  );
  return { payloadPath, manifestPath };
}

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
    await expect(stat(join(runsRoot, ".archive", "restore-me.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(join(runsRoot, ".archive", "restore-me.manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes a standard GNU-tar-readable tar.gz payload with metadata in the sidecar manifest", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "tar-format", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTrackArtifacts(runsRoot, "tar-format");
    await mkdir(join(runsRoot, "tar-format", "empty-dir"), { recursive: true });
    await writeFile(join(runsRoot, "tar-format", "artifact.txt"), "hello", "utf8");

    await archiveRun({
      runsRoot,
      runId: "tar-format",
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    const payloadPath = join(runsRoot, ".archive", "tar-format.tar.gz");
    const manifestPath = join(runsRoot, ".archive", "tar-format.manifest.json");
    const payloadBytes = await readFile(payloadPath);
    expect(payloadBytes.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));

    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      schemaVersion: 2,
      payloadFormat: "tar.gz",
      runId: "tar-format",
      workflowId: "workflow-a",
      lastTimestamp: "2026-01-01T00:00:00.000Z",
      status: "completed",
    });
    const read = await readArchiveManifest(runsRoot, "tar-format");
    expect(read.manifest).toMatchObject({ schemaVersion: 2, payloadFormat: "tar.gz" });

    const entries = await listPayloadEntries(payloadPath);
    expect(entries).toEqual([
      "artifact.txt",
      "branches/",
      "branches/branch-1.json",
      "branches/branch-1.state.json",
      "empty-dir/",
      "events.jsonl",
      "global-state.json",
      "steps/",
      "steps/0001-branch-step/",
      "steps/0001-branch-step/document-1.md",
      "track.json",
    ]);

    try {
      const { stdout } = await execFileAsync("tar", ["-tzf", payloadPath]);
      const gnuEntries = stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .sort();
      expect(gnuEntries).toEqual(entries);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  });

  it("fails archive creation on a symlink and preserves the hot run with no archive output", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "unsafe-entry", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeFile(join(runsRoot, "unsafe-entry", "artifact.txt"), "hello", "utf8");
    await symlink("/etc/passwd", join(runsRoot, "unsafe-entry", "unsafe-link"));

    await expect(
      archiveRun({ runsRoot, runId: "unsafe-entry", now: new Date("2026-01-03T00:00:00.000Z") }),
    ).rejects.toThrow(/unsafe entry.*unsafe-link/u);

    await expect(readFile(join(runsRoot, "unsafe-entry", "artifact.txt"), "utf8")).resolves.toBe(
      "hello",
    );
    await expect(stat(join(runsRoot, "unsafe-entry", "events.jsonl"))).resolves.toBeDefined();
    await expect(stat(join(runsRoot, ".archive", "unsafe-entry.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(join(runsRoot, ".archive", "unsafe-entry.manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails archive creation on a hardlinked file and preserves the hot run with no archive output", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "hardlinked-entry", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeFile(join(runsRoot, "hardlinked-entry", "artifact.txt"), "hello", "utf8");
    await link(
      join(runsRoot, "hardlinked-entry", "artifact.txt"),
      join(runsRoot, "hardlinked-entry", "artifact-link.txt"),
    );

    await expect(
      archiveRun({
        runsRoot,
        runId: "hardlinked-entry",
        now: new Date("2026-01-03T00:00:00.000Z"),
      }),
    ).rejects.toThrow(/unsafe entry.*hardlink/u);

    await expect(
      readFile(join(runsRoot, "hardlinked-entry", "artifact.txt"), "utf8"),
    ).resolves.toBe("hello");
    await expect(
      readFile(join(runsRoot, "hardlinked-entry", "artifact-link.txt"), "utf8"),
    ).resolves.toBe("hello");
    await expect(stat(join(runsRoot, "hardlinked-entry", "events.jsonl"))).resolves.toBeDefined();
    const archiveEntries = await readdir(join(runsRoot, ".archive")).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
          return [];
        }
        throw error;
      },
    );
    expect(archiveEntries).toEqual([]);
  });

  it("restores a historical archive without injecting synthetic state", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    const event = {
      id: "no-track-workflow.started",
      runId: "no-track-run",
      workflowId: "workflow-a",
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: "v0",
      payload: {},
    };
    await writeCraftedArchive(runsRoot, "no-track-run", [
      {
        path: "events.jsonl",
        type: "0",
        content: Buffer.from(`${JSON.stringify(event)}\n`, "utf8"),
      },
    ]);

    await restoreArchivedRun({ runsRoot, runId: "no-track-run" });

    const runDir = join(runsRoot, "no-track-run");
    const classification = await classifyRunState({
      runDir,
      events: await readRunEvents(runDir),
    });
    expect(classification.state).toBe("stale");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
    await expect(stat(join(runsRoot, "no-track-run", "track.json"))).rejects.toMatchObject({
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

  it("reports the existing hot run before a missing or invalid manifest without side effects", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    const cases: readonly {
      readonly runId: string;
      readonly manifestText?: string;
    }[] = [
      { runId: "existing-without-manifest" },
      { runId: "existing-with-invalid-manifest", manifestText: "{not json" },
    ];
    for (const candidate of cases) {
      const runDir = join(runsRoot, candidate.runId);
      await mkdir(runDir, { recursive: true });
      await writeFile(join(runDir, "artifact.txt"), "hot-content", "utf8");
      const archiveDir = join(runsRoot, ".archive");
      await mkdir(archiveDir, { recursive: true });
      const payloadPath = join(archiveDir, `${candidate.runId}.tar.gz`);
      await writeFile(payloadPath, "payload-sentinel", "utf8");
      const manifestPath = join(archiveDir, `${candidate.runId}.manifest.json`);
      if (candidate.manifestText !== undefined) {
        await writeFile(manifestPath, candidate.manifestText, "utf8");
      }
      const payloadBefore = await readFile(payloadPath);
      const manifestBefore =
        candidate.manifestText === undefined ? undefined : await readFile(manifestPath);

      await expect(restoreArchivedRun({ runsRoot, runId: candidate.runId })).rejects.toThrow(
        /already exists in hot storage/u,
      );

      await expect(readFile(join(runDir, "artifact.txt"), "utf8")).resolves.toBe("hot-content");
      expect((await readFile(payloadPath)).equals(payloadBefore)).toBe(true);
      if (manifestBefore !== undefined) {
        expect((await readFile(manifestPath)).equals(manifestBefore)).toBe(true);
      } else {
        await expect(stat(manifestPath)).rejects.toMatchObject({ code: "ENOENT" });
      }
      await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
    }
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
    const archivedEntries = await listPayloadEntries(
      join(runsRoot, ".archive", "tracked-run.tar.gz"),
    );
    expect(archivedEntries).toEqual([
      "branches/",
      "branches/branch-1.json",
      "branches/branch-1.state.json",
      "events.jsonl",
      "global-state.json",
      "steps/",
      "steps/0001-branch-step/",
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

  it("does not remove the hot directory when writing an archive payload fails", async ({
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
        writePayload: async () => {
          throw new Error("injected payload write failure");
        },
      }),
    ).rejects.toThrow("injected payload write failure");

    await expect(stat(join(runsRoot, "payload-failure"))).resolves.toBeDefined();
    await expect(stat(join(runsRoot, ".archive", "payload-failure.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(join(runsRoot, ".archive", "payload-failure.manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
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
    expect(entries.sort()).toEqual(["atomic-write.manifest.json", "atomic-write.tar.gz"]);
  });

  it("removes its temporary files and payload and preserves the hot run when the manifest rename fails", async ({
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
    await expect(stat(join(runsRoot, ".archive", "rename-failure.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(runsRoot, "rename-failure"))).resolves.toBeDefined();
    const read = await readArchiveManifest(runsRoot, "rename-failure");
    expect(read.manifest).toBeUndefined();
    expect(read.problem?.message).toMatch(/could not be read/u);
  });

  it("rejects unsupported and legacy archive manifest versions through the lifecycle reader", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      join(runsRoot, ".archive", "versioned-run.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 3,
        payloadFormat: "tar.gz",
        runId: "versioned-run",
        archivedAt: "2026-01-02T00:00:00.000Z",
        sourceRunDir: join(runsRoot, "versioned-run"),
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(runsRoot, ".archive", "legacy-run.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        runId: "legacy-run",
        archivedAt: "2026-01-02T00:00:00.000Z",
        sourceRunDir: join(runsRoot, "legacy-run"),
      })}\n`,
      "utf8",
    );

    const scan = await readArchiveManifests(runsRoot);
    expect(scan.manifests).toEqual([]);
    expect(scan.problems).toEqual([
      expect.objectContaining({
        entry: "legacy-run.manifest.json",
        code: "unsupported-schema-version",
      }),
      expect.objectContaining({
        entry: "versioned-run.manifest.json",
        code: "unsupported-schema-version",
      }),
    ]);

    const single = await readArchiveManifest(runsRoot, "versioned-run");
    expect(single.manifest).toBeUndefined();
    expect(single.problem).toMatchObject({ code: "unsupported-schema-version" });
    expect(single.problem?.message).toMatch(/unsupported schemaVersion/u);

    const legacy = await readArchiveManifest(runsRoot, "legacy-run");
    expect(legacy.manifest).toBeUndefined();
    expect(legacy.problem).toMatchObject({ code: "unsupported-schema-version" });
    await expect(restoreArchivedRun({ runsRoot, runId: "legacy-run" })).rejects.toThrow(
      /cannot be restored/u,
    );
    await expect(
      stat(join(runsRoot, ".archive", "legacy-run.manifest.json")),
    ).resolves.toBeDefined();
    await expect(stat(join(runsRoot, "legacy-run"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a manifest that omits or misstates the tar.gz payload format", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      join(runsRoot, ".archive", "no-format.manifest.json"),
      `${JSON.stringify({ schemaVersion: 2, runId: "no-format" })}\n`,
      "utf8",
    );
    await writeFile(
      join(runsRoot, ".archive", "json-format.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "json.gz",
        runId: "json-format",
      })}\n`,
      "utf8",
    );

    const scan = await readArchiveManifests(runsRoot);
    expect(scan.manifests).toEqual([]);
    expect(scan.problems).toEqual([
      expect.objectContaining({
        entry: "json-format.manifest.json",
        code: "invalid-payload-format",
      }),
      expect.objectContaining({ entry: "no-format.manifest.json", code: "invalid-payload-format" }),
    ]);
  });

  it("refuses restore and delete on unsupported or invalid manifests without changing files", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });

    const cases: readonly { readonly runId: string; readonly manifestText: string }[] = [
      {
        runId: "legacy-manifest",
        manifestText: `${JSON.stringify({ schemaVersion: 1, runId: "legacy-manifest" })}\n`,
      },
      {
        runId: "future-manifest",
        manifestText: `${JSON.stringify({
          schemaVersion: 3,
          payloadFormat: "tar.gz",
          runId: "future-manifest",
        })}\n`,
      },
      {
        runId: "wrong-format-manifest",
        manifestText: `${JSON.stringify({
          schemaVersion: 2,
          payloadFormat: "json.gz",
          runId: "wrong-format-manifest",
        })}\n`,
      },
      {
        runId: "malformed-manifest",
        manifestText: "{not json",
      },
      {
        runId: "mismatch-manifest",
        manifestText: `${JSON.stringify({
          schemaVersion: 2,
          payloadFormat: "tar.gz",
          runId: "other-run",
        })}\n`,
      },
    ];

    for (const candidate of cases) {
      const manifestPath = join(runsRoot, ".archive", `${candidate.runId}.manifest.json`);
      const payloadPath = join(runsRoot, ".archive", `${candidate.runId}.tar.gz`);
      await writeFile(manifestPath, candidate.manifestText, "utf8");
      await writeFile(payloadPath, "payload-sentinel", "utf8");
      const manifestBefore = await readFile(manifestPath);
      const payloadBefore = await readFile(payloadPath);

      await expect(restoreArchivedRun({ runsRoot, runId: candidate.runId })).rejects.toThrow(
        /cannot be restored/u,
      );
      await expect(deleteRun({ runsRoot, runId: candidate.runId })).rejects.toThrow(
        /cannot be deleted/u,
      );

      expect((await readFile(manifestPath)).equals(manifestBefore)).toBe(true);
      expect((await readFile(payloadPath)).equals(payloadBefore)).toBe(true);
      await expect(stat(join(runsRoot, candidate.runId))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("refuses restore when the sidecar manifest is missing and preserves the payload", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    const payloadPath = join(runsRoot, ".archive", "no-manifest.tar.gz");
    await writeFile(payloadPath, "payload-sentinel", "utf8");

    await expect(restoreArchivedRun({ runsRoot, runId: "no-manifest" })).rejects.toThrow(
      /cannot be restored.*archive manifest is missing/u,
    );
    await expect(stat(join(runsRoot, "no-manifest"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(payloadPath)).resolves.toBeDefined();
  });

  it("flags an archive manifest whose runId disagrees with its file name", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      join(runsRoot, ".archive", "expected-run.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "tar.gz",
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
    const payloadPath = join(runsRoot, ".archive", "restore-retry.tar.gz");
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
    await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFile(payloadPath)).equals(payloadBefore)).toBe(true);
    expect((await readFile(manifestPath)).equals(manifestBefore)).toBe(true);

    await restoreArchivedRun({ runsRoot, runId: "restore-retry" });
    await expect(readFile(join(runsRoot, "restore-retry", "artifact.txt"), "utf8")).resolves.toBe(
      "hello",
    );
    await expect(stat(payloadPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(manifestPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects path traversal, absolute paths, links, and device entries during restore", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    const unsafeArchives: readonly {
      readonly runId: string;
      readonly entries: readonly CraftedEntry[];
    }[] = [
      {
        runId: "traversal-run",
        entries: [{ path: "../escape.txt", type: "0", size: 1 }],
      },
      {
        runId: "absolute-run",
        entries: [{ path: "/tmp/escape.txt", type: "0", size: 1 }],
      },
      {
        runId: "symlink-run",
        entries: [{ path: "link", type: "2", linkpath: "/etc/passwd" }],
      },
      {
        runId: "hardlink-run",
        entries: [{ path: "hard", type: "1", linkpath: "/etc/passwd" }],
      },
      {
        runId: "fifo-run",
        entries: [{ path: "fifo", type: "6" }],
      },
      {
        runId: "device-run",
        entries: [{ path: "null", type: "3" }],
      },
    ];

    for (const unsafe of unsafeArchives) {
      const { payloadPath, manifestPath } = await writeCraftedArchive(
        runsRoot,
        unsafe.runId,
        unsafe.entries,
      );
      await expect(restoreArchivedRun({ runsRoot, runId: unsafe.runId })).rejects.toThrow();
      await expect(stat(join(runsRoot, unsafe.runId))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(payloadPath)).resolves.toBeDefined();
      await expect(stat(manifestPath)).resolves.toBeDefined();
    }
  });

  it("rejects malformed gzip and malformed tar payloads without leaving staging or hot files", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });

    const malformed: readonly {
      readonly runId: string;
      readonly payload: Buffer;
      readonly pattern: RegExp;
    }[] = [
      {
        runId: "bad-gzip",
        payload: Buffer.from("not gzip at all"),
        pattern: /not a valid gzip archive/u,
      },
      {
        runId: "bad-tar",
        payload: gzipSync(Buffer.from("not a tar archive")),
        pattern: /not a valid tar archive/u,
      },
    ];
    for (const candidate of malformed) {
      await writeFile(join(runsRoot, ".archive", `${candidate.runId}.tar.gz`), candidate.payload);
      await writeFile(
        join(runsRoot, ".archive", `${candidate.runId}.manifest.json`),
        `${JSON.stringify({ schemaVersion: 2, payloadFormat: "tar.gz", runId: candidate.runId })}\n`,
        "utf8",
      );
      await expect(restoreArchivedRun({ runsRoot, runId: candidate.runId })).rejects.toThrow(
        candidate.pattern,
      );
      await expect(stat(join(runsRoot, candidate.runId))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        stat(join(runsRoot, ".archive", `${candidate.runId}.tar.gz`)),
      ).resolves.toBeDefined();
    }
  });

  it("reports a missing payload without creating a hot run and keeps archive metadata", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-lifecycle-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    const manifestPath = join(runsRoot, ".archive", "missing-payload.manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "tar.gz",
        runId: "missing-payload",
        status: "completed",
      })}\n`,
      "utf8",
    );

    await expect(restoreArchivedRun({ runsRoot, runId: "missing-payload" })).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(runsRoot, "missing-payload"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, ".staging"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(manifestPath)).resolves.toBeDefined();
  });

  it("keeps the archive manifest parser and path literals single-homed (PS-R6)", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const pathsSource = await readFile(join(here, "../../artifacts/paths.ts"), "utf8");
    const archiveSource = await readFile(join(here, "archive.ts"), "utf8");
    const codecSource = await readFile(join(here, "../archive/archive.ts"), "utf8");
    const evidenceArchiveSource = await readFile(
      join(here, "../../../evidence/archive/archive.ts"),
      "utf8",
    );
    const summariesSource = await readFile(join(here, "../../summaries/run-summaries.ts"), "utf8");
    const reservedSource = await readFile(join(here, "../../run-identifier.ts"), "utf8");
    const createDirectorySource = await readFile(
      join(here, "../../artifacts/create-run-directory.ts"),
      "utf8",
    );
    const trailstepSource = await readFile(
      join(here, "../../../../contracts/trailstep/trailstep.ts"),
      "utf8",
    );
    const layoutSource = await readFile(
      join(here, "../../../../contracts/trailstep/storage-layout.ts"),
      "utf8",
    );

    expect(pathsSource).toContain("export function parseArchiveManifest");
    expect(pathsSource).toContain("export const ARCHIVE_MANIFEST_SCHEMA_VERSION = 2");
    expect(pathsSource).toContain('export const ARCHIVE_PAYLOAD_FORMAT = "tar.gz"');
    expect(pathsSource).toContain("export function archiveManifestPath");
    expect(pathsSource).toContain("export function archivePayloadPath");
    expect(pathsSource).toContain("export function storageArchiveDir");
    expect(pathsSource).toContain("export function storagePinPath");
    expect(pathsSource).toContain("export async function validateStorageRunId");
    expect(pathsSource).toContain("export async function pathExists");
    expect(pathsSource).not.toContain(".json.gz");
    expect(layoutSource).toContain('RUNS_ARCHIVE_DIR_NAME = ".archive"');
    expect(trailstepSource).toContain("RUNS_ARCHIVE_DIR_NAME");

    for (const source of [archiveSource, codecSource, evidenceArchiveSource, summariesSource]) {
      expect(source).not.toMatch(/\.manifest\.json/u);
      expect(source).not.toMatch(/["']\.archive\/?["']/u);
      expect(source).not.toMatch(/function parseArchiveManifest\b/u);
      expect(source).not.toContain(".json.gz");
    }
    expect(archiveSource).not.toContain("contentBase64");
    expect(codecSource).toContain('from "tar"');
    expect(evidenceArchiveSource).not.toContain("ARCHIVE_DIR");
    expect(evidenceArchiveSource).not.toMatch(/JSON\.parse/u);
    expect(summariesSource).not.toMatch(/JSON\.parse/u);
    expect(reservedSource).not.toMatch(/["']\.archive\/?["']/u);
    expect(createDirectorySource).not.toMatch(/["']\.archive\/?["']/u);
  });
});
