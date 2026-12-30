import { chmod, lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import {
  serializeWatchCursorRecord,
  trailstepMcpCursorDir,
  trailstepMcpDir,
  watchCursorPath,
} from "../../../../contracts/trailstep/trailstep.js";
import {
  ARCHIVE_MANIFEST_SCHEMA_VERSION,
  ARCHIVE_PAYLOAD_FORMAT,
  archiveManifestPath,
} from "../../artifacts/artifacts.js";
import {
  applyStorageLifecycle,
  planStorageLifecycle,
  pruneGeneratedMcpToolJsons,
  pruneGeneratedMcpToolJsonsOnStartup,
} from "../lifecycle.js";
import { applyMcpCursorDelete } from "./mcp.js";

const TEST_ROOT = tmpDir("trailstep-storage-s2-tests-");

async function setup(taskId: string) {
  const cwd = join(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  const mcpDir = trailstepMcpDir(cwd);
  await mkdir(mcpDir, { recursive: true });
  await mkdir(runsRoot, { recursive: true });
  return { cwd, trailstepRoot, runsRoot, mcpDir };
}

async function writeCursor(cwd: string, runId: string, cursor = 12): Promise<string> {
  const path = watchCursorPath(cwd, runId);
  await mkdir(trailstepMcpCursorDir(cwd), { recursive: true });
  await writeFile(path, serializeWatchCursorRecord(runId, cursor), "utf8");
  return path;
}

describe("MCP legacy tool JSON and cursor cleanup", () => {
  it("moves ownership parsing/prune into core and deletes only TrailStep-owned tool JSON", async ({
    task,
  }) => {
    const { cwd, mcpDir } = await setup(task.id);
    const owned = join(mcpDir, "trst_stale.json");
    const foreign = join(mcpDir, "trst_foreign.json");
    const malformed = join(mcpDir, "trst_bad.json");
    const unrelated = join(mcpDir, "notes.json");
    await writeFile(owned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    await writeFile(foreign, JSON.stringify({ generatedBy: "someone-else" }), "utf8");
    await writeFile(malformed, "{not json", "utf8");
    await writeFile(unrelated, JSON.stringify({ generatedBy: "trailstep" }), "utf8");

    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({
      cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      policy,
    });
    expect(planned.map((action) => `${action.action}:${action.target}`)).toEqual([
      "mcp-delete-tool-json:trst_stale.json",
    ]);
    await expect(lstat(owned)).resolves.toBeDefined();

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot: join(cwd, ".trailstep", "runs"),
      policy,
    });
    expect(result.failures).toEqual([]);
    expect(result.applied.map((action) => `${action.action}:${action.target}`)).toEqual([
      "mcp-delete-tool-json:trst_stale.json",
    ]);
    await expect(lstat(owned)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(foreign)).resolves.toBeDefined();
    await expect(lstat(malformed)).resolves.toBeDefined();
    await expect(lstat(unrelated)).resolves.toBeDefined();

    // The CLI startup wrapper delegates to the same single core routine.
    await writeFile(owned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    const pruned = await pruneGeneratedMcpToolJsons({ cwd });
    expect(pruned).toEqual({ pruned: [resolve(owned)], failures: [] });
    const messages: string[] = [];
    await pruneGeneratedMcpToolJsonsOnStartup({
      cwd,
      writeStderr: (message) => messages.push(message),
    });
    expect(messages).toEqual([]);
    await expect(
      pruneGeneratedMcpToolJsons({ cwd: join(cwd, "no-trailstep-here") }),
    ).resolves.toEqual({ pruned: [], failures: [] });
  });

  it("plans and applies stale cursor deletion for malformed/orphan/missing runs while preserving live, archived, and foreign files", async ({
    task,
  }) => {
    const { cwd, trailstepRoot, runsRoot, mcpDir } = await setup(task.id);
    const hotCursor = await writeCursor(cwd, "hot-run");
    const archivedCursor = await writeCursor(cwd, "archived-run");
    const missingCursor = await writeCursor(cwd, "gone-run");
    const malformedCursor = join(trailstepMcpCursorDir(cwd), "malformed.json");
    await writeFile(malformedCursor, "{not json", "utf8");
    const orphanNameCursor = join(trailstepMcpCursorDir(cwd), "other-name.json");
    await writeFile(orphanNameCursor, serializeWatchCursorRecord("hot-run", 3), "utf8");
    const invalidRunIdCursor = join(trailstepMcpCursorDir(cwd), "invalid-run.json");
    await writeFile(invalidRunIdCursor, serializeWatchCursorRecord("../escape", 1), "utf8");
    const corruptManifestCursor = await writeCursor(cwd, "broken-archive");
    const instructions = join(trailstepMcpCursorDir(cwd), "instructions.md");
    const foreign = join(trailstepMcpCursorDir(cwd), "foreign.txt");
    await writeFile(instructions, "keep instructions", "utf8");
    await writeFile(foreign, "keep foreign", "utf8");

    await mkdir(join(runsRoot, "hot-run"), { recursive: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      archiveManifestPath(runsRoot, "archived-run"),
      `${JSON.stringify({
        schemaVersion: ARCHIVE_MANIFEST_SCHEMA_VERSION,
        payloadFormat: ARCHIVE_PAYLOAD_FORMAT,
        runId: "archived-run",
      })}\n`,
      "utf8",
    );
    await writeFile(archiveManifestPath(runsRoot, "broken-archive"), "{not json", "utf8");

    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
    expect(
      planned
        .filter((action) => action.action === "mcp-delete-cursor")
        .map((action) => action.target)
        .sort(),
    ).toEqual(["gone-run.json", "invalid-run.json", "malformed.json", "other-name.json"].sort());

    const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining("broken-archive.manifest.json")]);
    await expect(lstat(hotCursor)).resolves.toBeDefined();
    await expect(lstat(archivedCursor)).resolves.toBeDefined();
    await expect(lstat(instructions)).resolves.toBeDefined();
    await expect(lstat(foreign)).resolves.toBeDefined();
    for (const stale of [missingCursor, malformedCursor, orphanNameCursor, invalidRunIdCursor]) {
      await expect(lstat(stale)).rejects.toMatchObject({ code: "ENOENT" });
    }
    // A corrupt/unreadable archive manifest does not prove the run absent;
    // the cursor is preserved like the tmp owner check.
    await expect(lstat(corruptManifestCursor)).resolves.toBeDefined();
    // Action path points at the removed cursor file; the mcp dir itself remains.
    await expect(lstat(join(trailstepRoot, "mcp"))).resolves.toBeDefined();
    await expect(lstat(join(mcpDir, ".cursor"))).resolves.toBeDefined();
    expect(await readFile(instructions, "utf8")).toBe("keep instructions");
  });
  it("keeps cursors when a manifest is unsupported or a cursor is unreadable, with warnings", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setup(task.id);
    const unsupportedCursor = await writeCursor(cwd, "legacy-archive");
    const unreadableCursor = await writeCursor(cwd, "unreadable-run");
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      archiveManifestPath(runsRoot, "legacy-archive"),
      `${JSON.stringify({
        schemaVersion: 1,
        payloadFormat: "json.gz",
        runId: "legacy-archive",
      })}\n`,
      "utf8",
    );
    await chmod(unreadableCursor, 0o000);
    try {
      const policy = {
        enabled: true,
        archiveAfterDays: false as const,
        deleteAfterDays: false as const,
      };
      const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
      expect(planned.filter((action) => action.action.startsWith("mcp-"))).toEqual([]);
      const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
      expect(result.failures).toEqual([]);
      expect(
        result.warnings.some((warning) => warning.includes("legacy-archive.manifest.json")),
      ).toBe(true);
      expect(result.warnings.some((warning) => warning.includes("unreadable-run.json"))).toBe(true);
      await expect(lstat(unsupportedCursor)).resolves.toBeDefined();
      await expect(lstat(unreadableCursor)).resolves.toBeDefined();
    } finally {
      await chmod(unreadableCursor, 0o644);
    }
  });

  it("warns when the mcp directory cannot be read instead of silently skipping prune", async ({
    task,
  }) => {
    const { cwd, mcpDir } = await setup(task.id);
    await chmod(mcpDir, 0o000);
    try {
      const result = await pruneGeneratedMcpToolJsons({ cwd });
      expect(result.pruned).toEqual([]);
      expect(result.failures).toEqual([]);
      expect(
        result.warnings?.some(
          (warning) => warning.includes("could not read MCP directory") && warning.includes(mcpDir),
        ),
      ).toBe(true);
      const messages: string[] = [];
      await pruneGeneratedMcpToolJsonsOnStartup({
        cwd,
        writeStderr: (message) => messages.push(message),
      });
      expect(messages.join("")).toContain("could not read MCP directory");
    } finally {
      await chmod(mcpDir, 0o755);
    }
  });

  it("skips MCP cleanup when the mcp container is a symlink and touches nothing outside", async ({
    task,
  }) => {
    const { cwd, runsRoot, mcpDir } = await setup(task.id);
    await rm(mcpDir, { recursive: true, force: true });
    const outside = join(cwd, "outside-mcp");
    await mkdir(join(outside, ".cursor"), { recursive: true });
    const owned = join(outside, "trst_stale.json");
    await writeFile(owned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    const cursor = join(outside, ".cursor", "gone-run.json");
    await writeFile(cursor, serializeWatchCursorRecord("gone-run", 1), "utf8");
    await symlink(outside, mcpDir);

    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
    expect(planned.filter((action) => action.action.startsWith("mcp-"))).toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
    expect(result.failures).toEqual([]);
    expect(result.applied.filter((action) => action.action.startsWith("mcp-"))).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("MCP cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(owned)).resolves.toBeDefined();
    await expect(lstat(cursor)).resolves.toBeDefined();
  });

  it("skips MCP cursor cleanup when mcp/.cursor is a symlink while still pruning owned tool JSON", async ({
    task,
  }) => {
    const { cwd, runsRoot, mcpDir } = await setup(task.id);
    const owned = join(mcpDir, "trst_stale.json");
    await writeFile(owned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    const outside = join(cwd, "outside-cursor");
    await mkdir(outside, { recursive: true });
    const malformed = join(outside, "malformed.json");
    await writeFile(malformed, "{not json", "utf8");
    await symlink(outside, join(mcpDir, ".cursor"));

    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
    expect(planned.filter((action) => action.action === "mcp-delete-cursor")).toEqual([]);
    expect(planned.filter((action) => action.action === "mcp-delete-tool-json")).toHaveLength(1);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
    expect(result.failures).toEqual([]);
    expect(result.applied.filter((action) => action.action === "mcp-delete-cursor")).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("MCP cursor cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(owned)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(malformed)).resolves.toBeDefined();
  });

  it("rechecks cursor staleness before apply delete and keeps cursors for runs that reappear", async ({
    task,
  }) => {
    const { cwd, trailstepRoot, runsRoot } = await setup(task.id);
    const currentCursor = await writeCursor(cwd, "gone-run");
    const manifestCursor = await writeCursor(cwd, "missing-archive");
    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
    const deleteActions = planned.filter((action) => action.action === "mcp-delete-cursor");
    expect(deleteActions.map((action) => action.target).sort()).toEqual([
      "gone-run.json",
      "missing-archive.json",
    ]);

    await mkdir(join(runsRoot, "gone-run"), { recursive: true });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(
      archiveManifestPath(runsRoot, "missing-archive"),
      `${JSON.stringify({
        schemaVersion: ARCHIVE_MANIFEST_SCHEMA_VERSION,
        payloadFormat: ARCHIVE_PAYLOAD_FORMAT,
        runId: "missing-archive",
      })}\n`,
      "utf8",
    );
    for (const action of deleteActions) {
      await applyMcpCursorDelete(action.path, { trailstepRoot, runsRoot });
    }
    await expect(lstat(currentCursor)).resolves.toBeDefined();
    await expect(lstat(manifestCursor)).resolves.toBeDefined();
  });

  it("reports an MCP cursor delete failure and continues the sweep", async ({ task }) => {
    const { cwd, trailstepRoot, runsRoot, mcpDir } = await setup(task.id);
    const owned = join(mcpDir, "trst_stale.json");
    await writeFile(owned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    const cursor = await writeCursor(cwd, "gone-run");
    const policy = {
      enabled: true,
      archiveAfterDays: false as const,
      deleteAfterDays: false as const,
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy });
    expect(
      planned.some(
        (action) => action.action === "mcp-delete-cursor" && action.target === "gone-run.json",
      ),
    ).toBe(true);
    const cursorDir = trailstepMcpCursorDir(cwd);
    await chmod(cursorDir, 0o555);
    try {
      const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0]).toMatchObject({
        action: "mcp-delete-cursor",
        target: "gone-run.json",
      });
      expect(result.applied.some((action) => action.action === "mcp-delete-tool-json")).toBe(true);
      await expect(lstat(cursor)).resolves.toBeDefined();
      await expect(lstat(owned)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await chmod(cursorDir, 0o755);
      await lstat(join(trailstepRoot, "mcp")).catch(() => undefined);
    }
  });
});
