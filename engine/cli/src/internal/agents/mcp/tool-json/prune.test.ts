import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../../test-support/isolated.js";
import { pruneGeneratedMcpToolJsons, pruneGeneratedMcpToolJsonsOnStartup } from "./prune.js";

const TEST_ROOT = tmpProject("trailstep-mcp-prune-tests-");

async function seed(cwd: string, name: string, content: string | Record<string, unknown>) {
  const dir = join(cwd, ".trailstep", "mcp");
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content), "utf8");
  return path;
}

describe("pruneGeneratedMcpToolJsons", () => {
  it("prunes TrailStep-owned generated files and preserves foreign, malformed, and unrelated files", async ({
    task,
  }) => {
    const cwd = resolve(TEST_ROOT, task.id);
    const owned = await seed(cwd, "trst_stale.json", {
      generatedBy: "trailstep",
      name: "trst_stale",
      workflowRef: "project/stale",
    });
    const foreign = await seed(cwd, "trst_foreign.json", {
      name: "trst_foreign",
      owner: "someone-else",
    });
    const malformed = await seed(cwd, "trst_bad.json", "{not json");
    const unrelated = await seed(cwd, "notes.json", { generatedBy: "trailstep" });

    const result = await pruneGeneratedMcpToolJsons({ cwd });

    expect(result.pruned).toEqual([owned]);
    expect(result.failures).toEqual([]);
    expect(existsSync(owned)).toBe(false);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(malformed)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  }, 60_000);

  it("is a no-op when no .trailstep/mcp directory exists", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-absent`);
    await expect(pruneGeneratedMcpToolJsons({ cwd })).resolves.toEqual({
      pruned: [],
      failures: [],
    });
  });

  it("startup cleanup writes warnings only to stderr and never throws", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-startup`);
    const owned = await seed(cwd, "trst_old.json", { generatedBy: "trailstep" });
    const foreign = await seed(cwd, "trst_keep.json", { generatedBy: "other" });
    const messages: string[] = [];
    await pruneGeneratedMcpToolJsonsOnStartup({ cwd, writeStderr: (m) => messages.push(m) });
    expect(existsSync(owned)).toBe(false);
    expect(existsSync(foreign)).toBe(true);
    expect(messages).toEqual([]);
  });
});
