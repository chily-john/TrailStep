import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  parseWatchCursorRecordText,
  TRAILSTEP_MCP_CURSOR_DIR_NAME,
  TRAILSTEP_MCP_DIR_NAME,
  trailstepRootPath,
  watchCursorFileName,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError, isRecord } from "../../../../json/json.js";
import { RUN_ID_PATTERN } from "../../run-store.js";
import {
  assertSafeDirectoryChain,
  inspectDirectoryChain,
  readArchiveManifest,
  unsafeContainerWarning,
} from "../storage/storage.js";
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
  /** Non-fatal scan warnings; omitted when there are none. */
  readonly warnings?: readonly string[];
}

/**
 * Delete legacy `trst_` JSON files carrying `generatedBy: "trailstep"`.
 * Files without the ownership marker (foreign, malformed, or unrelated) are
 * never removed.
 */
export async function pruneGeneratedMcpToolJsons(
  options: PruneGeneratedMcpToolJsonOptions = {},
): Promise<PruneGeneratedMcpToolJsonResult> {
  const trailstepRoot = resolveTrailstepRoot(options);
  const scan = await collectOwnedMcpToolJsons(trailstepRoot);
  const pruned: string[] = [];
  const failures: PruneGeneratedMcpToolJsonFailure[] = [];
  for (const filePath of scan.files) {
    try {
      const container = await assertSafeDirectoryChain(trailstepRoot, [TRAILSTEP_MCP_DIR_NAME]);
      if (container !== "ok") {
        throw new Error("MCP directory is not a real directory during prune.");
      }
      if (await removeOwnedMcpToolJson(filePath)) {
        pruned.push(filePath);
      }
    } catch (error) {
      failures.push({ filePath, message: errorMessage(error) });
    }
  }
  return {
    pruned,
    failures,
    ...(scan.warnings.length === 0 ? {} : { warnings: scan.warnings }),
  };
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
    for (const warning of result.warnings ?? []) {
      write(`${warning}\n`);
    }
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

  const mcpInspection = await inspectDirectoryChain(options.trailstepRoot, [
    TRAILSTEP_MCP_DIR_NAME,
  ]);
  if (mcpInspection.state === "missing") {
    return { actions, warnings };
  }
  if (mcpInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("MCP cleanup", mcpInspection));
    return { actions, warnings };
  }

  const toolScan = await collectOwnedMcpToolJsons(options.trailstepRoot);
  warnings.push(...toolScan.warnings);
  for (const filePath of toolScan.files) {
    actions.push({
      action: "mcp-delete-tool-json",
      target: basename(filePath),
      path: filePath,
      reason: "legacy TrailStep-owned generated MCP tool JSON is retired",
    });
  }

  const cursorInspection = await inspectDirectoryChain(options.trailstepRoot, [
    TRAILSTEP_MCP_DIR_NAME,
    TRAILSTEP_MCP_CURSOR_DIR_NAME,
  ]);
  if (cursorInspection.state === "missing") {
    return { actions, warnings };
  }
  if (cursorInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("MCP cursor cleanup", cursorInspection));
    return { actions, warnings };
  }
  const cursorDir = join(
    options.trailstepRoot,
    TRAILSTEP_MCP_DIR_NAME,
    TRAILSTEP_MCP_CURSOR_DIR_NAME,
  );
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
    const assessment = await assessMcpCursor(filePath, name, options.runsRoot);
    if (assessment.warning !== undefined) {
      warnings.push(assessment.warning);
    }
    if (assessment.action === "delete") {
      actions.push({
        action: "mcp-delete-cursor",
        target: name,
        path: filePath,
        reason: assessment.reason ?? `referenced run for cursor ${name} no longer exists`,
      });
    }
  }
  return { actions, warnings };
}

export async function applyMcpToolJsonDelete(
  filePath: string,
  options: { readonly trailstepRoot: string },
): Promise<void> {
  const container = await assertSafeDirectoryChain(options.trailstepRoot, [TRAILSTEP_MCP_DIR_NAME]);
  if (container === "missing") {
    return;
  }
  await removeOwnedMcpToolJson(filePath);
}

export async function applyMcpCursorDelete(
  filePath: string,
  options: { readonly trailstepRoot: string; readonly runsRoot: string },
): Promise<void> {
  const container = await assertSafeDirectoryChain(options.trailstepRoot, [
    TRAILSTEP_MCP_DIR_NAME,
    TRAILSTEP_MCP_CURSOR_DIR_NAME,
  ]);
  if (container === "missing") {
    return;
  }
  const assessment = await assessMcpCursor(filePath, basename(filePath), options.runsRoot);
  if (assessment.action !== "delete") {
    return;
  }
  await rm(filePath, { force: true });
}

function resolveTrailstepRoot(options: PruneGeneratedMcpToolJsonOptions): string {
  if (options.trailstepRoot !== undefined) {
    return resolve(options.trailstepRoot);
  }
  return resolve(trailstepRootPath(options.cwd ?? process.cwd()));
}

async function collectOwnedMcpToolJsons(trailstepRoot: string): Promise<{
  readonly files: readonly string[];
  readonly warnings: readonly string[];
}> {
  const inspection = await inspectDirectoryChain(trailstepRoot, [TRAILSTEP_MCP_DIR_NAME]);
  if (inspection.state === "missing") {
    return { files: [], warnings: [] };
  }
  if (inspection.state === "unsafe") {
    return { files: [], warnings: [unsafeContainerWarning("MCP tool JSON cleanup", inspection)] };
  }
  const outputDir = join(trailstepRoot, TRAILSTEP_MCP_DIR_NAME);
  let names: string[];
  try {
    names = await readdir(outputDir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { files: [], warnings: [] };
    }
    return {
      files: [],
      warnings: [`Warning: could not read MCP directory ${outputDir}: ${errorMessage(error)}`],
    };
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
  return { files: owned, warnings: [] };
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
): Promise<{
  readonly action: "delete" | "keep";
  readonly reason?: string;
  readonly warning?: string;
}> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    return {
      action: "keep",
      warning: `Warning: could not read MCP cursor ${fileName}, keeping it: ${errorMessage(error)}`,
    };
  }
  const parsed = parseWatchCursorRecordText(text);
  if (!parsed.ok) {
    return { action: "delete", reason: `malformed cursor record: ${parsed.reason}` };
  }
  const runId = parsed.record.runId;
  if (runId === undefined) {
    return { action: "delete", reason: "orphan cursor record has no runId" };
  }
  if (RUN_ID_PATTERN.test(runId) === false) {
    return { action: "delete", reason: `orphan cursor references invalid run id ${runId}` };
  }
  const expectedFileName = watchCursorFileName(runId);
  if (expectedFileName !== fileName) {
    return {
      action: "delete",
      reason: `orphan cursor file name does not match run ${runId}`,
    };
  }
  if (await isHotRunDirectory(runsRoot, runId)) {
    return { action: "keep" };
  }
  const manifestRead = await readArchiveManifest(runsRoot, runId);
  if (manifestRead.problem !== undefined) {
    // The manifest exists but cannot be read or decoded, so the run is not
    // proved absent: keep the cursor conservatively. The archive manifest scan
    // already reports the problem warning.
    return { action: "keep" };
  }
  if (manifestRead.manifest !== undefined) {
    return { action: "keep" };
  }
  return { action: "delete", reason: `referenced run ${runId} no longer exists` };
}

async function isHotRunDirectory(runsRoot: string, runId: string): Promise<boolean> {
  try {
    const stats = await lstat(join(runsRoot, runId));
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}
