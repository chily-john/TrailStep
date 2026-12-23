import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  parseWatchCursorRecordText,
  TRAILSTEP_MCP_CURSOR_DIR_NAME,
  TRAILSTEP_MCP_DIR_NAME,
  trailstepMcpDir,
  watchCursorFileName,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError, isRecord } from "../../../../json/json.js";
import { RUN_ID_PATTERN } from "../../run-store.js";
import { readArchiveManifest } from "../storage/storage.js";
import type { StorageLifecycleAction, StorageLifecyclePlanResult } from "./action.js";

const MCP_TOOL_PREFIX = "trst_";
const JSON_SUFFIX = ".json";

export interface PruneGeneratedMcpToolJsonOptions {
  /** Project root whose `.trailstep/mcp/` layer is scanned. Defaults to cwd. */
  readonly cwd?: string;
  /** Direct `.trailstep` root; overrides `cwd` when present. */
  readonly trailstepRoot?: string;
}

export interface PruneGeneratedMcpToolJsonFailure {
  readonly filePath: string;
  readonly message: string;
}

export interface PruneGeneratedMcpToolJsonResult {
  /** Absolute paths of TrailStep-owned stale files removed. */
  readonly pruned: readonly string[];
  readonly failures: readonly PruneGeneratedMcpToolJsonFailure[];
}

/**
 * Delete legacy `trst_` JSON files carrying `generatedBy: "trailstep"`.
 * Files without the ownership marker (foreign, malformed, or unrelated) are
 * never removed.
 */
export async function pruneGeneratedMcpToolJsons(
  options: PruneGeneratedMcpToolJsonOptions = {},
): Promise<PruneGeneratedMcpToolJsonResult> {
  const outputDir = resolveMcpDir(options);
  const ownedFiles = await collectOwnedMcpToolJsons(outputDir);
  const pruned: string[] = [];
  const failures: PruneGeneratedMcpToolJsonFailure[] = [];
  for (const filePath of ownedFiles) {
    try {
      if (await removeOwnedMcpToolJson(filePath)) {
        pruned.push(filePath);
      }
    } catch (error) {
      failures.push({ filePath, message: errorMessage(error) });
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

export async function planMcpCleanupActions(options: {
  readonly trailstepRoot: string;
  readonly runsRoot: string;
}): Promise<StorageLifecyclePlanResult> {
  const actions: StorageLifecycleAction[] = [];
  const warnings: string[] = [];

  const mcpDir = join(options.trailstepRoot, TRAILSTEP_MCP_DIR_NAME);
  for (const filePath of await collectOwnedMcpToolJsons(mcpDir)) {
    actions.push({
      action: "mcp-delete-tool-json",
      target: filePath.slice(filePath.lastIndexOf("/") + 1),
      path: filePath,
      reason: "legacy TrailStep-owned generated MCP tool JSON is retired",
    });
  }

  const cursorDir = join(mcpDir, TRAILSTEP_MCP_CURSOR_DIR_NAME);
  let names: string[];
  try {
    names = await readdir(cursorDir);
  } catch (error) {
    if (!(isNodeError(error) && error.code === "ENOENT")) {
      warnings.push(`Warning: could not read MCP cursor directory: ${errorMessage(error)}`);
    }
    return { actions, warnings };
  }
  for (const name of names.sort()) {
    if (!name.endsWith(JSON_SUFFIX)) {
      continue;
    }
    const filePath = join(cursorDir, name);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(filePath);
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        warnings.push(`Warning: could not inspect MCP cursor ${name}: ${errorMessage(error)}`);
      }
      continue;
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      continue;
    }
    const stale = await assessMcpCursor(filePath, name, options.runsRoot);
    if (stale.stale) {
      actions.push({
        action: "mcp-delete-cursor",
        target: name,
        path: filePath,
        reason: stale.reason,
      });
    }
  }
  return { actions, warnings };
}

export async function applyMcpToolJsonDelete(filePath: string): Promise<void> {
  await removeOwnedMcpToolJson(filePath);
}

export async function applyMcpCursorDelete(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
}

function resolveMcpDir(options: PruneGeneratedMcpToolJsonOptions): string {
  if (options.trailstepRoot !== undefined) {
    return resolve(join(options.trailstepRoot, TRAILSTEP_MCP_DIR_NAME));
  }
  return resolve(trailstepMcpDir(options.cwd ?? process.cwd()));
}

async function collectOwnedMcpToolJsons(outputDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(outputDir);
  } catch {
    return [];
  }
  const owned: string[] = [];
  for (const name of names.sort()) {
    if (!name.startsWith(MCP_TOOL_PREFIX) || !name.endsWith(JSON_SUFFIX)) {
      continue;
    }
    const filePath = join(outputDir, name);
    if (await isTrailStepOwnedToolJson(filePath)) {
      owned.push(filePath);
    }
  }
  return owned;
}

async function removeOwnedMcpToolJson(filePath: string): Promise<boolean> {
  if (!(await isTrailStepOwnedToolJson(filePath))) {
    return false;
  }
  await rm(filePath, { force: true });
  return true;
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

async function assessMcpCursor(
  filePath: string,
  fileName: string,
  runsRoot: string,
): Promise<{ readonly stale: boolean; readonly reason: string }> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    return { stale: true, reason: `cursor record is unreadable: ${errorMessage(error)}` };
  }
  const parsed = parseWatchCursorRecordText(text);
  if (!parsed.ok) {
    return { stale: true, reason: `malformed cursor record: ${parsed.reason}` };
  }
  const runId = parsed.record.runId;
  if (runId === undefined) {
    return { stale: true, reason: "orphan cursor record has no runId" };
  }
  if (RUN_ID_PATTERN.test(runId) === false) {
    return { stale: true, reason: `orphan cursor references invalid run id ${runId}` };
  }
  const expectedFileName = watchCursorFileName(runId);
  if (expectedFileName !== fileName) {
    return { stale: true, reason: `orphan cursor file name does not match run ${runId}` };
  }
  if (await isHotRunDirectory(runsRoot, runId)) {
    return { stale: false, reason: "" };
  }
  const manifestRead = await readArchiveManifest(runsRoot, runId);
  if (manifestRead.manifest !== undefined) {
    return { stale: false, reason: "" };
  }
  return { stale: true, reason: `referenced run ${runId} no longer exists` };
}

async function isHotRunDirectory(runsRoot: string, runId: string): Promise<boolean> {
  try {
    const stats = await lstat(join(runsRoot, runId));
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}
