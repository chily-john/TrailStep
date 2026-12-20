import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  type authoring,
  isNodeError,
  MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION,
  normalizeShape,
  validateStructural,
} from "@trailstep/core";

import { listRegisteredWorkflowEntries } from "../../../workflows/registry/registry.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import {
  generateMcpToolJson,
  MCP_TOOL_OUTPUT_DIR,
  mcpToolInputFromWorkflow,
  mcpToolJsonPathForWorkflowId,
  mcpToolSourceHash,
} from "../tool-json/tool-json.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

/**
 * Regenerates `.trailstep/mcp/trst_<id>.json` for every registered workflow
 * and prunes orphaned files this tool owns (`generatedBy: "trailstep"`).
 *
 * Called from `trailstep update --workflows` (and `trailstep update` overall)
 * and from `trailstep mcp` startup, where the artifacts are a self-refreshing
 * cache. Files are rewritten unconditionally. Resolution failures are reported
 * per registration and never abort the refresh of the other entries. Foreign
 * `trst_*.json` files without the TrailStep ownership marker are never removed.
 */

export interface RegisteredMcpToolRefreshOptions {
  readonly cwd: string;
  readonly homeDir?: string;
}

interface RegisteredMcpToolRefreshFailure {
  readonly registeredRef: string;
  readonly message: string;
}

export interface RegisteredMcpToolRefreshResult {
  /** Absolute paths of the rewritten tool JSON files. */
  readonly generated: readonly string[];
  /** Absolute paths of orphaned TrailStep-owned tool JSON files that were removed. */
  readonly pruned: readonly string[];
  readonly failures: readonly RegisteredMcpToolRefreshFailure[];
}

export type McpToolJsonStaleReason = "missing" | "hash-mismatch" | "unsupported-schemaVersion";

export interface StaleRegisteredWorkflowMcpTool {
  readonly registeredRef: string;
  readonly filePath: string;
  readonly reason: McpToolJsonStaleReason;
}

export interface RegisteredMcpToolCheckResult {
  readonly ok: boolean;
  readonly stale: readonly StaleRegisteredWorkflowMcpTool[];
  /** Generated `trst_*.json` files with no matching registered workflow. */
  readonly orphans: readonly string[];
}

export async function refreshRegisteredWorkflowMcpTools(
  options: RegisteredMcpToolRefreshOptions,
): Promise<RegisteredMcpToolRefreshResult> {
  const entries = await listRegisteredWorkflowEntries({
    projectRoot: options.cwd,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });

  const generated: string[] = [];
  const failures: RegisteredMcpToolRefreshFailure[] = [];
  const expectedPaths = new Set<string>();

  for (const entry of entries) {
    const registeredRef = `${entry.namespace}/${entry.name}`;
    let workflow: Workflow | undefined;
    try {
      workflow = await resolveRegisteredWorkflow(registeredRef, options);
      expectedPaths.add(expectedToolJsonPath(entry.name, workflow?.id, options.cwd));
      if (workflow === undefined) {
        failures.push({
          registeredRef,
          message: "workflow definition could not be resolved",
        });
        continue;
      }
      const generatedPath = await generateMcpToolJson(
        mcpToolInputFromWorkflow(workflow, registeredRef),
        { projectDir: options.cwd },
      );
      expectedPaths.add(generatedPath);
      generated.push(generatedPath);
    } catch (error) {
      expectedPaths.add(expectedToolJsonPath(entry.name, workflow?.id, options.cwd));
      failures.push({
        registeredRef,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  const pruned: string[] = [];
  for (const filePath of await listUnmatchedToolJsonPaths(expectedPaths, options.cwd)) {
    if (!(await isTrailStepOwnedToolJson(filePath))) {
      continue;
    }
    try {
      await rm(filePath, { force: true });
      pruned.push(filePath);
    } catch (error) {
      failures.push({
        registeredRef: `orphan:${filePath}`,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  return { generated, pruned, failures };
}

/**
 * Checks generated per-workflow MCP tool JSON against the current registered
 * workflows without writing anything. Freshness reuses the recorded
 * `source.hash` fingerprint and the pinned `schemaVersion`; generated files
 * whose workflow is no longer registered are reported as orphans.
 */
export async function checkRegisteredWorkflowMcpTools(
  options: RegisteredMcpToolRefreshOptions,
): Promise<RegisteredMcpToolCheckResult> {
  const entries = await listRegisteredWorkflowEntries({
    projectRoot: options.cwd,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });

  const stale: StaleRegisteredWorkflowMcpTool[] = [];
  const expectedPaths = new Set<string>();

  for (const entry of entries) {
    const registeredRef = `${entry.namespace}/${entry.name}`;
    let workflow: Workflow | undefined;
    try {
      workflow = await resolveRegisteredWorkflow(registeredRef, options);
    } catch {
      workflow = undefined;
    }

    const filePath = expectedToolJsonPath(entry.name, workflow?.id, options.cwd);
    expectedPaths.add(filePath);

    if (workflow === undefined) {
      stale.push({ registeredRef, filePath, reason: "missing" });
      continue;
    }

    const expectedInput = mcpToolInputFromWorkflow(workflow, registeredRef);
    const reason = await checkToolJsonFile(filePath, {
      hash: mcpToolSourceHash(expectedInput.sourceContent),
      description: expectedInput.description,
      workflowRef: expectedInput.workflowRef,
      inputSchema: normalizeShape(expectedInput.inputShape ?? {}).jsonSchema,
    });
    if (reason !== undefined) {
      stale.push({ registeredRef, filePath, reason });
    }
  }

  const orphans = await listUnmatchedToolJsonPaths(expectedPaths, options.cwd);

  return {
    ok: stale.length === 0 && orphans.length === 0,
    stale,
    orphans,
  };
}

function expectedToolJsonPath(
  registrationName: string,
  workflowId: string | undefined,
  cwd: string,
): string {
  try {
    return mcpToolJsonPathForWorkflowId(workflowId ?? registrationName, {
      projectDir: cwd,
    });
  } catch {
    return join(
      resolve(cwd, MCP_TOOL_OUTPUT_DIR),
      `trst_${registrationName.replace(/[^A-Za-z0-9_-]+/gu, "_")}.json`,
    );
  }
}

async function listUnmatchedToolJsonPaths(
  expectedPaths: ReadonlySet<string>,
  cwd: string,
): Promise<string[]> {
  const outputDir = resolve(cwd, MCP_TOOL_OUTPUT_DIR);
  let names: string[] = [];
  try {
    names = await readdir(outputDir);
  } catch {
    names = [];
  }
  const unmatched: string[] = [];
  for (const name of names.sort()) {
    if (!name.startsWith("trst_") || !name.endsWith(".json")) {
      continue;
    }
    const filePath = join(outputDir, name);
    if (!expectedPaths.has(filePath)) {
      unmatched.push(filePath);
    }
  }
  return unmatched;
}

/**
 * Ownership marker for pruning: only files generated by TrailStep
 * (`generatedBy: "trailstep"`) may be removed during refresh.
 */
async function isTrailStepOwnedToolJson(filePath: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).generatedBy === "trailstep"
    );
  } catch {
    return false;
  }
}

export interface RegisteredMcpToolStartupRefreshOptions extends RegisteredMcpToolRefreshOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly writeStderr?: (message: string) => void;
}

/**
 * Startup refresh for `trailstep mcp`: regenerates the generated tool JSON
 * cache before the server loads it. Writes only to the provided stderr sink
 * (stdout is the MCP transport), never throws, and honors
 * `TRAILSTEP_MCP_STARTUP_REFRESH=0` as a kill-switch.
 */
export async function refreshRegisteredWorkflowMcpToolsOnStartup(
  options: RegisteredMcpToolStartupRefreshOptions,
): Promise<void> {
  const env = options.env ?? {};
  if (env.TRAILSTEP_MCP_STARTUP_REFRESH === "0") {
    return;
  }
  const write = options.writeStderr ?? ((message: string) => void process.stderr.write(message));
  try {
    const result = await refreshRegisteredWorkflowMcpTools(options);
    for (const failure of result.failures) {
      write(
        `Warning: could not refresh MCP tool JSON for ${failure.registeredRef}: ${failure.message}\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    write(`Warning: could not refresh MCP tool JSON at startup: ${message}\n`);
  }
}

async function resolveRegisteredWorkflow(
  registeredRef: string,
  options: RegisteredMcpToolRefreshOptions,
): Promise<Workflow | undefined> {
  const resolved = await resolveWorkflowReference(registeredRef, {
    cwd: options.cwd,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
  return resolved?.workflow as Workflow | undefined;
}

interface ExpectedMcpToolJson {
  readonly hash: string;
  readonly description: string;
  readonly workflowRef: string;
  readonly inputSchema: unknown;
}

async function checkToolJsonFile(
  filePath: string,
  expected: ExpectedMcpToolJson,
): Promise<McpToolJsonStaleReason | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "missing";
    }
    return "hash-mismatch";
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return "hash-mismatch";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "hash-mismatch";
  }
  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION) {
    return "unsupported-schemaVersion";
  }
  if (!validateStructural(record)) {
    return "hash-mismatch";
  }
  if (
    record.workflowRef !== expected.workflowRef ||
    record.description !== expected.description ||
    JSON.stringify(record.inputSchema) !== JSON.stringify(expected.inputSchema)
  ) {
    return "hash-mismatch";
  }
  const source = record.source;
  if (typeof source !== "object" || source === null || Array.isArray(source)) {
    return "hash-mismatch";
  }
  if ((source as Record<string, unknown>).hash !== expected.hash) {
    return "hash-mismatch";
  }
  return undefined;
}
