import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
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

async function setup(taskId: string) {
  const cwd = join("node_modules", ".tmp-trailstep-storage-s2-tests", taskId);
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
    ).toEqual(
      [
        "broken-archive.json",
        "gone-run.json",
        "invalid-run.json",
        "malformed.json",
        "other-name.json",
      ].sort(),
    );

    const result = await applyStorageLifecycle({ cwd, runsRoot, policy });
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining("broken-archive.manifest.json")]);
    await expect(lstat(hotCursor)).resolves.toBeDefined();
    await expect(lstat(archivedCursor)).resolves.toBeDefined();
    await expect(lstat(instructions)).resolves.toBeDefined();
    await expect(lstat(foreign)).resolves.toBeDefined();
    for (const stale of [
      missingCursor,
      malformedCursor,
      orphanNameCursor,
      invalidRunIdCursor,
      corruptManifestCursor,
    ]) {
      await expect(lstat(stale)).rejects.toMatchObject({ code: "ENOENT" });
    }
    // Action path points at the removed cursor file; the mcp dir itself remains.
    await expect(lstat(join(trailstepRoot, "mcp"))).resolves.toBeDefined();
    await expect(lstat(join(mcpDir, ".cursor"))).resolves.toBeDefined();
    expect(await readFile(instructions, "utf8")).toBe("keep instructions");
  });
});
