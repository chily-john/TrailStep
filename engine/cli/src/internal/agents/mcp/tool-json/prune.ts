/**
 * Legacy generated per-workflow MCP tool JSON cleanup.
 *
 * Per-workflow tool generation is retired (the MCP server exposes the fixed
 * six-tool surface), so `.trailstep/mcp/trst_*.json` files are no longer
 * written. Startup cleanup removes only stale files this tool owns
 * (`generatedBy: "trailstep"`); foreign files and malformed files are preserved.
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { isRecord } from "@trailstep/core";

/** Project-relative output directory for legacy generated per-workflow tool JSON. */
const MCP_TOOL_OUTPUT_DIR = join(".trailstep", "mcp");

interface PruneGeneratedMcpToolJsonOptions {
  /** Project root whose `.trailstep/mcp/` layer is scanned. Defaults to cwd. */
  readonly cwd?: string;
}

interface PruneGeneratedMcpToolJsonResult {
  /** Absolute paths of TrailStep-owned stale files removed. */
  readonly pruned: readonly string[];
  readonly failures: readonly { readonly filePath: string; readonly message: string }[];
}

/**
 * Delete legacy `trst_*.json` files carrying `generatedBy: "trailstep"`.
 * Files without the ownership marker (foreign, malformed, or unrelated) are
 * never removed.
 */
export async function pruneGeneratedMcpToolJsons(
  options: PruneGeneratedMcpToolJsonOptions = {},
): Promise<PruneGeneratedMcpToolJsonResult> {
  const outputDir = resolve(options.cwd ?? process.cwd(), MCP_TOOL_OUTPUT_DIR);
  let names: string[];
  try {
    names = await readdir(outputDir);
  } catch {
    return { pruned: [], failures: [] };
  }

  const pruned: string[] = [];
  const failures: { filePath: string; message: string }[] = [];
  for (const name of names.sort()) {
    if (!name.startsWith("trst_") || !name.endsWith(".json")) {
      continue;
    }
    const filePath = join(outputDir, name);
    if (!(await isTrailStepOwnedToolJson(filePath))) {
      continue;
    }
    try {
      await rm(filePath, { force: true });
      pruned.push(filePath);
    } catch (error) {
      failures.push({
        filePath,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }
  return { pruned, failures };
}

/**
 * Startup cleanup for `trailstep mcp`: non-fatal, stderr-only (stdout is the
 * MCP transport). Never throws.
 */
export async function pruneGeneratedMcpToolJsonsOnStartup(options: {
  readonly cwd: string;
  readonly writeStderr?: (message: string) => void;
}): Promise<void> {
  const write = options.writeStderr ?? ((message: string) => void process.stderr.write(message));
  try {
    const result = await pruneGeneratedMcpToolJsons({ cwd: options.cwd });
    for (const failure of result.failures) {
      write(
        `Warning: could not prune legacy MCP tool JSON ${failure.filePath}: ${failure.message}\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    write(`Warning: could not prune legacy MCP tool JSON at startup: ${message}\n`);
  }
}

async function isTrailStepOwnedToolJson(filePath: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) && parsed.generatedBy === "trailstep";
  } catch {
    return false;
  }
}
