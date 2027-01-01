import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MCP_TOOL_NAMES } from "../src/tools/tool_definitions.js";

const mcpRoot = join(import.meta.dirname, "..");
const cliRoot = join(import.meta.dirname, "../../cli");

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(path)));
    } else if (entry.name.endsWith(".ts")) {
      files.push(path);
    }
  }
  return files;
}

describe("MCP thin-wrapper architecture guard", () => {
  it("does not depend on or import @trailstep/cli (no CLI<->MCP cycle)", async () => {
    const pkg = JSON.parse(await readFile(join(mcpRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    for (const section of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
      expect(section?.["@trailstep/cli"]).toBeUndefined();
    }
    const cliPkg = JSON.parse(await readFile(join(cliRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(cliPkg.dependencies?.["@trailstep/mcp"]).toBe("workspace:*");

    for (const file of await sourceFiles(join(mcpRoot, "src"))) {
      const source = await readFile(file, "utf8");
      expect(source, file).not.toMatch(/from\s+["']@trailstep\/cli/u);
    }
  });

  it("keeps answer/resume/list/describe/watch wrappers free of resolver or state-classification logic", async () => {
    for (const relative of [
      "src/tools/discovery.ts",
      "src/tools/run_control.ts",
      "src/tools/trst_watch.ts",
    ]) {
      const source = await readFile(join(mcpRoot, relative), "utf8");
      expect(source, relative).not.toMatch(
        /resolveRunDirectory|classifyRunState|resolveWatchStop|toPublicWatchRunState|describeWatchCrash|statusFromEvents|readWatchRunTrail|readWatchRunEventsSince|extractWatchTerminalFailure|resolveWaitAnswerTarget|persistWaitAnswer|acquireResumeClaim/u,
      );
    }
    const watchSource = await readFile(join(mcpRoot, "src/tools/trst_watch.ts"), "utf8");
    expect(watchSource).toContain("runCliJson");
    expect(watchSource).toContain("--progress-jsonl");
    expect(watchSource).not.toMatch(/cursorDir|persistCursor|readPersistedCursor/u);
    const runControlSource = await readFile(join(mcpRoot, "src/tools/run_control.ts"), "utf8");
    expect(runControlSource).not.toContain("persistWaitAnswer");
    expect(runControlSource).not.toContain("acquireResumeClaim");
  });

  it("defines exactly the seven static tools at source with no per-workflow loader", async () => {
    expect(Object.values(MCP_TOOL_NAMES)).toEqual([
      "trst_list_workflows",
      "trst_describe_workflow",
      "trst_run_workflow",
      "trst_list_runs",
      "trst_watch",
      "trst_answer",
      "trst_resume",
    ]);
    const toolsSource = await readFile(join(mcpRoot, "src/tools/tools.ts"), "utf8");
    for (const name of Object.values(MCP_TOOL_NAMES)) {
      expect(toolsSource).toContain(
        `MCP_TOOL_NAMES.${Object.entries(MCP_TOOL_NAMES).find(([, value]) => value === name)?.[0]}`,
      );
    }
    for (const file of await sourceFiles(join(mcpRoot, "src"))) {
      const source = await readFile(file, "utf8");
      expect(source, file).not.toMatch(
        /loadPerWorkflowTools|resolvePerWorkflowToolsEnabled|\.trailstep.*trst_/u,
      );
    }
  });
});
