/**
 * Thin `run_workflow` tool adapter.
 *
 * Validates workflowRef + input, generates a real run name (same scheme as the
 * CLI's `generate-run-name.ts`), stages the input JSON to a private temporary
 * file, and spawns
 * `trailstep <workflowRef> <runName> --input-file <path>` as a detached
 * background process (the blocking runtime in
 * `@trailstep/core` run-workflow/initialize-run is intentionally NOT awaited).
 *
 * The input never enters argv. A single argv entry is capped by the platform
 * (MAX_ARG_STRLEN: 131 072 bytes on Linux), so the old inline `--input` form
 * made Node throw `spawn E2BIG` synchronously for large payloads. The staged
 * file lives in a 0700 temporary directory outside the run directory (file
 * mode 0600), is passed as an absolute path, and is removed once the run
 * materializes, the child exits, or verification gives up. There is no
 * practical input-size ceiling beyond memory and disk.
 *
 * It then verifies within a bounded budget (default 2 s, `verifyStartTimeoutMs`)
 * that the background run's directory actually materialized. It returns
 * `{ runId, runDir, status: "started" }` only once the run really exists;
 * otherwise it returns `{ status: "failed", error: { code, message } }` —
 * never a false "started" for a run that never exists (missing CLI entry,
 * spawn failure, or a background CLI that exits before creating the run).
 * A synchronous spawn throw (`E2BIG`, `ERR_INVALID_ARG_VALUE`, ...) is caught
 * and converted to the same structured result, so nothing in this tool rejects
 * with a raw spawn error. A failed result normally carries the predicted
 * `runId`/`runDir`; a synchronous spawn throw reports neither, because no run
 * was ever started.
 *
 * The win32 PATH fallback is refused: it resolves through a `.cmd` shim and a
 * shell, whose argument quoting is not trustworthy. Windows callers without an
 * explicit `cliEntry` must set `TRAILSTEP_CLI_ENTRY`. With a resolved CLI entry
 * the args are passed without a shell.
 *
 * The generated run name is passed to the CLI as the positional run name, so
 * the spawned run lands under `<runsRoot>`; core's `createRunDirectory` appends
 * `-2`, `-3`, ... when the name is taken, so the returned runId/runDir are read
 * back from the directory that actually materialized (never predicted).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  deriveWorkflowExportName,
  generateRunName,
  type PlainObject,
  resolveProjectScope,
} from "@trailstep/core";

import { resolveCliEntry, TRAILSTEP_CLI_ENTRY_ENV } from "./cli-entry.js";

export interface RunWorkflowToolOptions {
  /** Workflow reference (package id, bundle id, or direct workflow file path). */
  readonly workflowRef: string;
  /** Workflow input; must be a plain JSON object when provided. */
  readonly input?: unknown;
  /** Project directory the run executes in. Defaults to process.cwd(). */
  readonly cwd?: string;
  /** Environment for the background run. Defaults to process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Absolute path to the trailstep CLI entry (e.g. packages/cli/dist/index.js). */
  readonly cliEntry?: string;
  /** Test seam mirroring the CLI's run-name clock. */
  readonly now?: () => Date;
  /** Test seam mirroring the CLI's run-name random suffix. */
  readonly randomSuffix?: () => string;
  /** Test seam: platform used for the win32 PATH-fallback refusal. Defaults to process.platform. */
  readonly platform?: NodeJS.Platform;
  /** Bound (ms) for the post-spawn run-materialization check. Defaults to 2000. */
  readonly verifyStartTimeoutMs?: number;
}

interface RunWorkflowToolError {
  /** Machine-readable failure code: the Node spawn code (e.g. `E2BIG`) when one exists. */
  readonly code: string;
  /** Human-readable failure message. */
  readonly message: string;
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
  readonly error: RunWorkflowToolError;
  /**
   * Predicted run identity. Absent for a synchronous spawn throw, where no run
   * was ever started; the other failure paths keep the predicted identity.
   */
  readonly runId?: string;
  readonly runDir?: string;
}

export type RunWorkflowToolResult = RunWorkflowStartedResult | RunWorkflowFailedResult;

const defaultVerifyStartTimeoutMs = 2_000;
const verifyStartPollIntervalMs = 25;

export async function runWorkflowTool(
  options: RunWorkflowToolOptions,
): Promise<RunWorkflowToolResult> {
  const workflowRef = validateWorkflowRef(options.workflowRef);
  const input = validateInput(options.input);
  const cwd = options.cwd ?? process.cwd();
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...options.env,
  };

  // The canonical run-name scheme: `<readable-name>-<timestamp>-<random-hex>`.
  // The readable name is the workflow export name derived from the raw ref,
  // so the CLI and the MCP name the same workflow's run identically.
  const runName = generateRunName({
    exportName: deriveWorkflowExportName(workflowRef),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.randomSuffix === undefined ? {} : { randomSuffix: options.randomSuffix }),
  });

  // Runs-root parity with the CLI (`resolveProjectScope`): the project root is
  // discovered from cwd and `TRAILSTEP_RUNS_ROOT` resolves against it.
  const scope = await resolveProjectScope({ cwd, env });
  const runsRoot = scope.runsRoot;
  const runDir = join(runsRoot, runName);

  const cliEntry = resolveCliEntryForTool(options.cliEntry, env);
  const platform = options.platform ?? process.platform;

  // Precheck 1: the win32 PATH fallback needs a shell around the `.cmd` shim,
  // whose argument quoting is not trustworthy; refuse it with an actionable
  // error instead of spawning a doomed run.
  if (cliEntry === undefined && platform === "win32") {
    return {
      runId: runName,
      runDir,
      status: "failed",
      error: {
        code: "win32_path_fallback_refused",
        message: `run_workflow: refusing the win32 PATH fallback because cmd.exe would mangle the arguments. Set ${TRAILSTEP_CLI_ENTRY_ENV} to the built @trailstep/cli entry path.`,
      },
    };
  }

  // Precheck 2: an explicitly configured but missing CLI entry can never start
  // a run; report it instead of spawning and guessing.
  if (cliEntry !== undefined && !existsSync(cliEntry)) {
    return {
      runId: runName,
      runDir,
      status: "failed",
      error: {
        code: "cli_entry_not_found",
        message: `run_workflow: CLI entry not found: ${cliEntry}. Set ${TRAILSTEP_CLI_ENTRY_ENV} to a built @trailstep/cli entry path.`,
      },
    };
  }

  // Stage the input outside the run directory and pass an absolute path via
  // --input-file: the payload never enters argv, so the platform's per-argument
  // ceiling (MAX_ARG_STRLEN) no longer limits workflow inputs.
  let stagedInput: StagedInputFile;
  try {
    stagedInput = await stageInputFile(JSON.stringify(input));
  } catch (error) {
    return {
      status: "failed",
      error: {
        code: "input_file_failed",
        message: `run_workflow: unable to stage the workflow input file: ${errorMessage(error)}`,
      },
    };
  }

  // `trailstep <workflow-ref> [workflowRunName] [--input-file <path>]` — the
  // run command is the bare workflow-ref form; there is no `run` subcommand
  // token.
  const runArgs = [workflowRef, runName, "--input-file", stagedInput.path];
  const usePathFallback = cliEntry === undefined;
  const command = usePathFallback ? "trailstep" : process.execPath;
  const args = usePathFallback ? runArgs : [cliEntry, ...runArgs];

  try {
    // Detached background spawn: never await workflow completion here. No shell
    // is ever used (the win32 PATH fallback was refused above), so args arrive
    // at the CLI unmangled.
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      // A synchronous spawn throw (E2BIG, ERR_INVALID_ARG_VALUE, ...) happens
      // before any child or error listener exists. Return the documented
      // structured failure instead of rejecting with the raw error, and do not
      // invent a runId/runDir for a run nothing ever started.
      return spawnFailureResult(error);
    }
    child.unref();

    // Do not report "started" for a run that never exists: verify (bounded)
    // that the background run created its run directory, and surface spawn
    // errors or an early CLI exit instead.
    const verification = await verifyRunMaterialization(
      child,
      runsRoot,
      runName,
      runDir,
      options.verifyStartTimeoutMs ?? defaultVerifyStartTimeoutMs,
    );
    if (!verification.ok) {
      return { runId: runName, runDir, status: "failed", error: verification.error };
    }

    // Report the directory the background CLI actually created: a run-name
    // collision gives the run `<runName>-2`, and the stale `<runName>`
    // directory belongs to an earlier run.
    return {
      runId: basename(verification.runDir),
      runDir: verification.runDir,
      status: "started",
    };
  } finally {
    // The CLI reads the input file before it creates the run directory, so the
    // file is disposable as soon as verification returns — on every outcome,
    // including spawn and materialization failures.
    await stagedInput.cleanup();
  }
}

interface StagedInputFile {
  /** Absolute path to the staged JSON file. */
  readonly path: string;
  /** Best-effort removal of the file and its private temporary directory. */
  cleanup(): Promise<void>;
}

/**
 * Write the serialized workflow input to a private temporary file outside the
 * run directory. `mkdtemp` creates the directory with mode 0700; the file is
 * written with mode 0600. The returned absolute path is what the CLI receives
 * via `--input-file`, so no caller-controlled working directory affects it.
 */
async function stageInputFile(json: string): Promise<StagedInputFile> {
  const directory = await mkdtemp(join(tmpdir(), "trailstep-mcp-input-"));
  const inputPath = join(directory, "input.json");
  try {
    await writeFile(inputPath, json, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    path: inputPath,
    cleanup: async () => {
      // Best-effort: a failed cleanup must not turn a started run into a
      // rejected call.
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

/** The documented structured failure for a spawn that threw synchronously. */
function spawnFailureResult(error: unknown): RunWorkflowFailedResult {
  return {
    status: "failed",
    error: {
      code: nodeErrorCode(error) ?? "spawn_failed",
      message: `run_workflow: failed to spawn the background run: ${errorMessage(error)}`,
    },
  };
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && code !== "" ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type StartVerification =
  | { readonly ok: true; readonly runDir: string }
  | { readonly ok: false; readonly error: RunWorkflowToolError };

/**
 * Bounded post-spawn check that the run actually materializes. Reports OK only
 * once a run directory produced by THIS spawn exists (see
 * `resolveMaterializedRunDir`); surfaces a spawn error or a background CLI that
 * exits before creating one. Never waits longer than `budgetMs`, preserving the
 * bounded-time contract. The error/exit listeners attached here also keep a
 * late spawn failure from becoming an unhandled `error` event.
 */
async function verifyRunMaterialization(
  child: ChildProcess,
  runsRoot: string,
  runName: string,
  predictedRunDir: string,
  budgetMs: number,
): Promise<StartVerification> {
  let spawnError: NodeJS.ErrnoException | undefined;
  let exitInfo:
    | { readonly code: number | null; readonly signal: NodeJS.Signals | null }
    | undefined;
  child.on("error", (error: NodeJS.ErrnoException) => {
    spawnError = error;
  });
  child.on("exit", (code, signal) => {
    exitInfo = { code, signal };
  });

  const earlyFailure = async (): Promise<StartVerification | undefined> => {
    if (spawnError !== undefined) {
      return {
        ok: false,
        error: {
          code: nodeErrorCode(spawnError) ?? "spawn_failed",
          message: `run_workflow: failed to spawn the background run: ${spawnError.message}`,
        },
      };
    }
    if (exitInfo !== undefined) {
      const how = exitInfo.code === null ? `signal ${exitInfo.signal}` : `code ${exitInfo.code}`;
      // The exiting CLI may create its run directory in the same tick it exits;
      // re-check before declaring the run never materialized.
      const materializedAfterExit = await resolveMaterializedRunDir(runsRoot, runName);
      if (materializedAfterExit !== undefined) {
        return { ok: true, runDir: materializedAfterExit };
      }
      return {
        ok: false,
        error: {
          code: "cli_exited_early",
          message: `run_workflow: background CLI exited with ${how} before ${predictedRunDir} appeared; not reporting status "started".`,
        },
      };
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
    },
  };
}

/**
 * Resolve the run directory the background CLI actually created.
 *
 * `createRunDirectory` appends `-2`, `-3`, ... when the chosen name is taken, so the directory
 * this tool predicts is not necessarily the one used. Verifying the predicted path could report
 * `started` for a STALE directory left by an earlier run whose id collided.
 */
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

/**
 * Whether `dir` is a run directory written by the run we are verifying: `events.jsonl` exists,
 * is non-empty, and its first event belongs to the directory's own runId. A stale directory
 * from an earlier run that merely shares the base name fails that runId check, which is why
 * the base name alone cannot be trusted here.
 */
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
      // A run that fails input validation writes workflow.failed first, so the runId — not the
      // event type — is the reliable identity check.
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

/**
 * Resolve the trailstep CLI entry to run via `process.execPath`.
 *
 * The shared resolver (see `cli-entry.ts`) handles the explicit option, the
 * `TRAILSTEP_CLI_ENTRY` env override and the running-process detection. The
 * node_modules/workspace walk-up is disabled here on purpose: this tool's
 * win32 PATH-fallback refusal depends on the CLI entry being explicitly
 * configured, so an implicit lookup must not silently replace the PATH
 * fallback with a workspace build.
 */
function resolveCliEntryForTool(
  cliEntry: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const resolved = resolveCliEntry(env, {
    ...(cliEntry === undefined ? {} : { cliEntry }),
    allowWorkspaceLookup: false,
  });
  return resolved === undefined ? undefined : resolve(resolved);
}
