/**
 * Thin `run_workflow` wrapper over the CLI `run` contract.
 *
 * Generates the canonical run name through the shared core generator, stages
 * the input JSON to a private temporary file (never argv, so there is no
 * platform argv ceiling), and spawns the CLI as a detached
 * `trailstep <workflowRef> <runName> --input-file <path> --json` process.
 *
 * The CLI owns discovery, pre-run validation, run creation, and the machine
 * JSON contract. This wrapper only verifies that the background run directory
 * actually materialized before returning `status: "started"`; a CLI that exits
 * before materializing surfaces its machine error JSON (for example
 * `validation_failed` with diagnostics/schema/exampleInput) as the structured
 * failure, and a spawn/timeout failure never reports a false "started".
 */
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  deriveWorkflowExportName,
  generateRunName,
  type PlainObject,
  resolveProjectScope,
} from "@trailstep/core";
import {
  buildSpawnEnv,
  errorMessage,
  nodeErrorCode,
  resolveCliEntry,
  type StagedTempFile,
  stageTempJson,
  TRAILSTEP_CLI_ENTRY_ENV,
} from "./cli_spawn.js";

export interface RunWorkflowToolOptions {
  /** Workflow reference (package id, bundle id, or direct workflow file path). */
  readonly workflowRef: string;
  /** Workflow input; must be a plain JSON object when provided. */
  readonly input?: unknown;
  /** Project directory the run executes in. Defaults to process.cwd(). */
  readonly cwd?: string;
  /** Environment for the background run. Defaults to process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Absolute path to the trailstep CLI entry (e.g. engine/cli/dist/index.js). */
  readonly cliEntry?: string;
  /** Home directory override for the spawned CLI's global discovery. */
  readonly homeDir?: string;
  /** Test seam mirroring the CLI's run-name clock. */
  readonly now?: () => Date;
  /** Test seam mirroring the CLI's run-name random suffix. */
  readonly randomSuffix?: () => string;
  /** Test seam: platform used for the win32 PATH-fallback refusal. Defaults to process.platform. */
  readonly platform?: NodeJS.Platform;
  /** Bound (ms) for the post-spawn run-materialization check. Defaults to 10000. */
  readonly verifyStartTimeoutMs?: number;
}

export interface RunWorkflowStartedResult {
  readonly runId: string;
  readonly runDir: string;
  /** "started" only once the background run's directory actually exists. */
  readonly status: "started";
}

export interface RunWorkflowFailedResult {
  readonly status: "failed";
  /** Why the run never materialized. */
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: Record<string, unknown>;
  };
  /** Predicted run identity (absent for a synchronous spawn throw). */
  readonly runId?: string;
  readonly runDir?: string;
}

export type RunWorkflowToolResult = RunWorkflowStartedResult | RunWorkflowFailedResult;

const defaultVerifyStartTimeoutMs = 10_000;
const verifyStartPollIntervalMs = 25;

export async function runWorkflowTool(
  options: RunWorkflowToolOptions,
): Promise<RunWorkflowToolResult> {
  const workflowRef = validateWorkflowRef(options.workflowRef);
  const input = validateInput(options.input);
  const cwd = options.cwd ?? process.cwd();
  const env = buildSpawnEnv(options.env, options.homeDir);

  const runName = generateRunName({
    exportName: deriveWorkflowExportName(workflowRef),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.randomSuffix === undefined ? {} : { randomSuffix: options.randomSuffix }),
  });

  const scope = await resolveProjectScope({ cwd, env });
  const runsRoot = scope.runsRoot;
  const runDir = join(runsRoot, runName);

  const platform = options.platform ?? process.platform;
  const cliEntry = resolveCliEntryForTool(options.cliEntry, env, platform);

  if (cliEntry === undefined && platform === "win32") {
    return {
      runId: runName,
      runDir,
      status: "failed",
      error: {
        code: "win32_path_fallback_refused",
        message: `run_workflow: refusing the win32 PATH fallback because cmd.exe would mangle the arguments. Set ${TRAILSTEP_CLI_ENTRY_ENV} to the built @trailstep/cli entry path.`,
        details: {},
      },
    };
  }

  if (cliEntry !== undefined && !existsSync(cliEntry)) {
    return {
      runId: runName,
      runDir,
      status: "failed",
      error: {
        code: "cli_entry_not_found",
        message: `run_workflow: CLI entry not found: ${cliEntry}. Set ${TRAILSTEP_CLI_ENTRY_ENV} to a built @trailstep/cli entry path.`,
        details: {},
      },
    };
  }

  let stagedInput: StagedTempFile;
  try {
    stagedInput = await stageTempJson(JSON.stringify(input), "trailstep-mcp-input-");
  } catch (error) {
    return {
      status: "failed",
      error: {
        code: "input_file_failed",
        message: `run_workflow: unable to stage the workflow input file: ${errorMessage(error)}`,
        details: {},
      },
    };
  }

  const stderrStaging = await stageStderrCapture().then(
    (capture) => ({ ok: true as const, capture }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!stderrStaging.ok) {
    await stagedInput.cleanup();
    return {
      status: "failed",
      error: {
        code: "stderr_capture_failed",
        message: `run_workflow: unable to stage the background run stderr sink: ${errorMessage(stderrStaging.error)}`,
        details: {},
      },
    };
  }
  const stderrCapture = stderrStaging.capture;

  const runArgs = [workflowRef, runName, "--input-file", stagedInput.path, "--json"];
  const usePathFallback = cliEntry === undefined;
  const command = usePathFallback ? "trailstep" : process.execPath;
  const args = usePathFallback ? runArgs : [cliEntry, ...runArgs];

  try {
    let child: ChildProcess;
    try {
      // Redirect the detached CLI's stderr to a private file rather than a
      // pipe to this process: the MCP tool returns long before the run ends,
      // and a later child stderr write (mirrored provider warnings/errors)
      // must never hit EPIPE from a closed read end (nor fail when the MCP
      // server exits). The file keeps early-exit machine error envelopes
      // readable while start materialization is verified.
      child = spawn(command, args, {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "ignore", stderrCapture.fd],
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      return spawnFailureResult(error);
    } finally {
      closeStderrCaptureFd(stderrCapture);
    }
    child.unref();

    const verification = await verifyRunMaterialization({
      child,
      runsRoot,
      runName,
      predictedRunDir: runDir,
      budgetMs: options.verifyStartTimeoutMs ?? defaultVerifyStartTimeoutMs,
      readStderr: () => readCapturedStderr(stderrCapture.path),
    });
    // Best-effort retry after the detached run exits: on platforms that
    // cannot unlink an open file this is the next safe moment to remove it.
    child.once("close", () => {
      void stderrCapture.cleanup();
    });
    if (!verification.ok) {
      return { runId: runName, runDir, status: "failed", error: verification.error };
    }
    return {
      runId: basename(verification.runDir),
      runDir: verification.runDir,
      status: "started",
    };
  } finally {
    await stagedInput.cleanup();
    await stderrCapture.cleanup();
  }
}

interface StderrCapture {
  readonly path: string;
  readonly fd: number;
  cleanup(): Promise<void>;
}

async function stageStderrCapture(): Promise<StderrCapture> {
  const directory = await mkdtemp(join(tmpdir(), "trailstep-mcp-stderr-"));
  const path = join(directory, "stderr.log");
  try {
    const fd = openSync(path, "w", 0o600);
    return {
      path,
      fd,
      cleanup: () => rm(directory, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

function closeStderrCaptureFd(capture: StderrCapture): void {
  try {
    closeSync(capture.fd);
  } catch {
    // Already closed; child keeps its inherited descriptor.
  }
}

const MAX_CAPTURED_STDERR_BYTES = 1_000_000;

async function readCapturedStderr(path: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "r");
    const buffer = Buffer.allocUnsafe(MAX_CAPTURED_STDERR_BYTES);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) {
        break;
      }
      total += bytesRead;
    }
    return buffer.toString("utf8", 0, total);
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function spawnFailureResult(error: unknown): RunWorkflowFailedResult {
  const errno = nodeErrorCode(error);
  return {
    status: "failed",
    error: {
      code: "spawn_failed",
      message: `run_workflow: failed to spawn the background run: ${errorMessage(error)}`,
      details: errno === undefined ? {} : { errno },
    },
  };
}

type StartVerification =
  | { readonly ok: true; readonly runDir: string }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly details?: Record<string, unknown>;
      };
    };

async function verifyRunMaterialization(options: {
  readonly child: ChildProcess;
  readonly runsRoot: string;
  readonly runName: string;
  readonly predictedRunDir: string;
  readonly budgetMs: number;
  readonly readStderr: () => Promise<string>;
}): Promise<StartVerification> {
  const { child, runsRoot, runName, predictedRunDir, budgetMs } = options;
  let spawnError: NodeJS.ErrnoException | undefined;
  let exitInfo:
    | { readonly code: number | null; readonly signal: NodeJS.Signals | null }
    | undefined;
  child.on("error", (error: NodeJS.ErrnoException) => {
    spawnError = error;
  });
  child.on("close", (code, signal) => {
    exitInfo = { code, signal };
  });

  const earlyFailure = async (): Promise<StartVerification | undefined> => {
    if (spawnError !== undefined) {
      const errno = nodeErrorCode(spawnError);
      return {
        ok: false,
        error: {
          code: "spawn_failed",
          message: `run_workflow: failed to spawn the background run: ${spawnError.message}`,
          details: errno === undefined ? {} : { errno },
        },
      };
    }
    if (exitInfo !== undefined) {
      const materializedAfterExit = await resolveMaterializedRunDir(runsRoot, runName);
      if (materializedAfterExit !== undefined) {
        return { ok: true, runDir: materializedAfterExit };
      }
      const stderr = await options.readStderr();
      return { ok: false, error: failureFromEarlyExit(exitInfo, stderr) };
    }
    return undefined;
  };

  const deadline = Date.now() + Math.max(0, budgetMs);
  while (Date.now() < deadline) {
    const materialized = await resolveMaterializedRunDir(runsRoot, runName);
    if (materialized !== undefined) {
      return { ok: true, runDir: materialized };
    }
    const failure = await earlyFailure();
    if (failure !== undefined) {
      return failure;
    }
    await sleep(Math.max(1, Math.min(verifyStartPollIntervalMs, deadline - Date.now())));
  }

  const materialized = await resolveMaterializedRunDir(runsRoot, runName);
  if (materialized !== undefined) {
    return { ok: true, runDir: materialized };
  }
  const failure = await earlyFailure();
  if (failure !== undefined) {
    return failure;
  }
  return {
    ok: false,
    error: {
      code: "run_not_materialized",
      message: `run_workflow: ${predictedRunDir} did not appear within ${budgetMs}ms; not reporting status "started" for a run that never materialized.`,
      details: {},
    },
  };
}

function failureFromEarlyExit(
  exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null },
  stderr: string,
): { readonly code: string; readonly message: string; readonly details?: Record<string, unknown> } {
  const envelope = parseMachineErrorEnvelope(stderr);
  if (envelope !== undefined) {
    return envelope;
  }
  const how = exit.code === null ? `signal ${exit.signal}` : `code ${exit.code}`;
  return {
    code: "cli_exited_early",
    message: `run_workflow: background CLI exited with ${how} before the run appeared; not reporting status "started".`,
    details: { exitCode: exit.code, signal: exit.signal },
  };
}

function parseMachineErrorEnvelope(
  stderr: string,
):
  | { readonly code: string; readonly message: string; readonly details?: Record<string, unknown> }
  | undefined {
  const raw = stderr.trim();
  if (raw.length === 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      typeof (parsed as { readonly error?: unknown }).error !== "object" ||
      (parsed as { readonly error?: unknown }).error === null
    ) {
      return undefined;
    }
    const error = (parsed as { readonly error: Record<string, unknown> }).error;
    if (typeof error.code !== "string" || typeof error.message !== "string") {
      return undefined;
    }
    return {
      code: error.code,
      message: error.message,
      details:
        typeof error.details === "object" && error.details !== null && !Array.isArray(error.details)
          ? (error.details as Record<string, unknown>)
          : {},
    };
  } catch {
    return undefined;
  }
}

async function resolveMaterializedRunDir(
  runsRoot: string,
  runName: string,
): Promise<string | undefined> {
  const exact = join(runsRoot, runName);
  if (await isNonEmptyRunDir(exact)) {
    return exact;
  }
  for (let suffix = 2; suffix <= 50; suffix += 1) {
    const candidate = join(runsRoot, `${runName}-${suffix}`);
    if (await isNonEmptyRunDir(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function isNonEmptyRunDir(dir: string): Promise<boolean> {
  try {
    const contents = await readFile(join(dir, "events.jsonl"), "utf8");
    const firstLine = contents.split("\n").find((line) => line.trim().length > 0);
    if (firstLine === undefined) {
      return false;
    }
    const first: unknown = JSON.parse(firstLine);
    if (typeof first !== "object" || first === null) {
      return false;
    }
    const candidate = first as { readonly type?: unknown; readonly runId?: unknown };
    if (typeof candidate.runId === "string") {
      return candidate.runId === basename(dir);
    }
    return candidate.type === "workflow.started";
  } catch {
    return false;
  }
}

function validateWorkflowRef(workflowRef: unknown): string {
  if (typeof workflowRef !== "string" || workflowRef.trim() === "") {
    throw new Error("run_workflow: workflowRef must be a non-empty string.");
  }
  return workflowRef.trim();
}

function validateInput(input: unknown): PlainObject {
  if (input === undefined || input === null) {
    return {};
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("run_workflow: input must be a JSON object.");
  }
  return input as PlainObject;
}

function resolveCliEntryForTool(
  cliEntry: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string | undefined {
  // On win32 the PATH fallback is refused (cmd.exe quoting); an explicit
  // cliEntry/TRAILSTEP_CLI_ENTRY is the only accepted source. Everywhere else
  // the shared workspace/installed CLI lookup resolves the CLI entry.
  const resolved = resolveCliEntry(env, {
    ...(cliEntry === undefined ? {} : { cliEntry }),
    allowWorkspaceLookup: platform !== "win32",
  });
  return resolved === undefined ? undefined : resolve(resolved);
}
