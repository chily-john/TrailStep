/**
 * Background continue support for `trailstep continue <run> --background`
 * and the MCP `trst_resume` contract.
 *
 * A continue re-enters the whole workflow and can take minutes, so this starts
 * a detached CLI continue and returns as soon as the child has demonstrably
 * begun. Only one continue may drive a run at a time: before spawning, it
 * checks the durable run lock for a live owner and takes a short-lived per-run
 * resume claim (an atomic link-created file in tmp, owned by this process and
 * then by the spawned child).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { link, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type authoring,
  findLifecycleTerminalEvent,
  isBlockedWorkflowOutput,
  isPidAlive,
  listCurrentPendingWaits,
  observeRunLock,
  type ResolvedRunDirectory,
  type RunDirectoryContext,
  readEventsForRun,
  readRunLock,
  resolveProjectScope,
  resolveRunDirectory,
  selectCurrentLifecycleCycle,
} from "@trailstep/core";

import { resolveCliEntry, TRAILSTEP_CLI_ENTRY_ENV } from "@trailstep/mcp";

import { ambientEnv } from "../../../../invocation/invocation.js";
import { parseMachineErrorEnvelope } from "./machine-error-envelope.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export type ContinueStatus =
  | "completed"
  | "blocked"
  | "waiting"
  | "cancelled"
  | "failed"
  | "running"
  | "unknown"
  | "already-running";

export interface BackgroundContinueOptions {
  /** Run name (under the runs root) or run directory path. */
  readonly runId: string;
  /** Execution cwd for run-directory and workflow resolution. Defaults to process.cwd(). */
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit CLI entry path (highest precedence). */
  readonly cliEntry?: string;
  /**
   * Injectable continue runner (test seam). An injected runner is awaited to
   * completion; the default path starts a detached CLI continue and returns
   * once it began.
   */
  readonly runner?: ContinueRunner;
  /** Bound (ms) for the post-spawn verification that the continue started. */
  readonly verifyStartTimeoutMs?: number;
  /** Start the detached child in machine mode so provider stderr is captured, not mirrored. */
  readonly machineJson?: boolean;
}

export interface BackgroundContinueResult {
  readonly resumed: boolean;
  readonly runDir?: string;
  readonly status?: ContinueStatus;
  /** True when the continue is still executing in the background. */
  readonly background?: boolean;
  /** True when a live continue already owns the run; no child was spawned. */
  readonly alreadyRunning?: boolean;
  readonly error?: string;
  /** Stable CLI failure discriminator (only present on failure). */
  readonly code?: string;
  /** Typed machine-error details carried from a child/injected continue envelope. */
  readonly details?: unknown;
}

export interface ContinueRunnerOptions {
  readonly cliEntry: string;
  readonly runDir: string;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export type ContinueRunner = (options: ContinueRunnerOptions) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

const defaultVerifyStartTimeoutMs = 10_000;
const verifyPollIntervalMs = 50;

export async function startContinueInBackground(
  options: BackgroundContinueOptions,
): Promise<BackgroundContinueResult> {
  const invocationCwd = options.cwd ?? process.cwd();
  // Match trst_watch and run_workflow: when no explicit env is passed, honor
  // the process environment (TRAILSTEP_RUNS_ROOT / TRAILSTEP_PROJECT_ROOT).
  const env = options.env ?? ambientEnv();
  const scope = await resolveProjectScope({ cwd: invocationCwd, env });
  const context: RunDirectoryContext = {
    projectRoot: scope.projectRoot,
    env,
  };

  let resolvedRun: ResolvedRunDirectory;
  try {
    resolvedRun = await resolveRunDirectory(options.runId, context);
  } catch (error) {
    return {
      resumed: false,
      code: "run_not_found",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (resolvedRun.kind === "missing") {
    return {
      resumed: false,
      code: "run_not_found",
      error: `Run not found or unreadable: ${options.runId}`,
    };
  }

  let events: readonly Event[];
  try {
    events = await readEventsForRun(resolvedRun.runDir);
  } catch (error) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      code: "run_not_continuable",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const startedEvent = events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      code: "run_not_continuable",
      error: `Run has no workflow.started event: ${resolvedRun.runDir}`,
    };
  }

  const cliEntry = resolveContinueCliEntry(options.cliEntry, env);
  if (!cliEntry) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      code: "cli_entry_not_found",
      error: `Could not resolve the @trailstep/cli entry; set ${TRAILSTEP_CLI_ENTRY_ENV}.`,
    };
  }

  if (await runHasLiveOwner(resolvedRun.runDir)) {
    return alreadyRunningResult(resolvedRun.runDir);
  }

  const claim = await acquireResumeClaim(resolvedRun.runDir);
  if (claim === undefined) {
    return alreadyRunningResult(resolvedRun.runDir);
  }

  const runner = options.runner;
  if (runner !== undefined) {
    try {
      const runResult = await runner({
        cliEntry,
        runDir: resolvedRun.runDir,
        cwd: invocationCwd,
        env: context.env,
      });
      return await describeContinueResult(resolvedRun.runDir, runResult);
    } finally {
      await claim.release();
    }
  }

  let started: Awaited<ReturnType<typeof spawnContinueDetached>>;
  try {
    started = await spawnContinueDetached({
      cliEntry,
      runDir: resolvedRun.runDir,
      cwd: invocationCwd,
      env: context.env,
      claim,
      ...(options.machineJson === true ? { machineJson: true } : {}),
      ...(options.verifyStartTimeoutMs === undefined
        ? {}
        : { verifyStartTimeoutMs: options.verifyStartTimeoutMs }),
    });
  } catch (error) {
    await claim.release();
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      status: "failed",
      code: "continue_failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (started.status === "failed") {
    await claim.release();
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      status: "failed",
      code: started.code ?? "continue_failed",
      ...(started.error === undefined ? {} : { error: started.error }),
      ...(started.details === undefined ? {} : { details: started.details }),
    };
  }

  const after = await readEventsForRun(resolvedRun.runDir).catch(() => [] as readonly Event[]);
  const status = statusFromEvents(after);
  return {
    resumed: true,
    runDir: resolvedRun.runDir,
    status,
    ...(status === "running" ? { background: true } : {}),
  };
}

/**
 * Resolve the CLI entry used for the detached child through the shared
 * `@trailstep/mcp` resolver (explicit option, `TRAILSTEP_CLI_ENTRY` override,
 * running CLI process, then workspace lookup) so CLI and MCP apply one
 * normalization/resolution policy.
 */
export function resolveContinueCliEntry(
  cliEntry: string | undefined,
  env: Readonly<Record<string, string | undefined>> = {},
): string | undefined {
  return resolveCliEntry(env, {
    ...(cliEntry === undefined ? {} : { cliEntry }),
    allowWorkspaceLookup: true,
  });
}

async function runHasLiveOwner(runDir: string): Promise<boolean> {
  const observation = await observeRunLock(runDir);
  return observation.status === "observed" && observation.owner === "live";
}

function alreadyRunningResult(runDir: string): BackgroundContinueResult {
  return {
    resumed: true,
    runDir,
    status: "already-running",
    background: true,
    alreadyRunning: true,
  };
}

interface ResumeClaim {
  readonly attachChild: (pid: number | undefined) => Promise<void>;
  readonly release: () => Promise<void>;
}

interface ResumeClaimRecord {
  readonly schemaVersion: 1;
  readonly runDir: string;
  readonly nonce: string;
  readonly serverPid: number;
  readonly childPid?: number;
  readonly createdAt: number;
}

const resumeClaimFreshWindowMs = 30_000;

function resumeClaimPath(runDir: string): string {
  const key = createHash("sha256").update(runDir).digest("hex");
  return join(tmpdir(), `trailstep-mcp-resume-${key}.claim.json`);
}

function parseClaim(text: string): ResumeClaimRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.runDir !== "string" ||
    typeof record.nonce !== "string" ||
    typeof record.serverPid !== "number" ||
    typeof record.createdAt !== "number" ||
    (record.childPid !== undefined && typeof record.childPid !== "number")
  ) {
    return undefined;
  }
  return record as unknown as ResumeClaimRecord;
}

function claimIsActive(record: ResumeClaimRecord | undefined): boolean {
  if (record === undefined) {
    return false;
  }
  if (record.childPid !== undefined) {
    return isPidAlive(record.childPid);
  }
  return Date.now() - record.createdAt < resumeClaimFreshWindowMs && isPidAlive(record.serverPid);
}

async function acquireResumeClaim(runDir: string): Promise<ResumeClaim | undefined> {
  const claimPath = resumeClaimPath(runDir);
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const record: ResumeClaimRecord = {
    schemaVersion: 1,
    runDir,
    nonce,
    serverPid: process.pid,
    createdAt: Date.now(),
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tempPath = `${claimPath}.${nonce}.tmp`;
    await writeFile(tempPath, JSON.stringify(record), "utf8");
    try {
      await link(tempPath, claimPath);
      await unlink(tempPath).catch(() => undefined);
      return {
        attachChild: async (pid) => {
          if (pid === undefined) {
            return;
          }
          const updated: ResumeClaimRecord = { ...record, childPid: pid };
          const updateTemp = `${claimPath}.${nonce}.update`;
          await writeFile(updateTemp, JSON.stringify(updated), "utf8");
          await rename(updateTemp, claimPath);
        },
        release: async () => {
          const current = await readClaim(claimPath);
          if (current?.nonce !== nonce) {
            return;
          }
          await unlink(claimPath).catch(() => undefined);
        },
      };
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        return undefined;
      }
      const existing = await readClaim(claimPath);
      if (claimIsActive(existing)) {
        return undefined;
      }
      await unlink(claimPath).catch(() => undefined);
    }
  }

  return undefined;
}

async function readClaim(claimPath: string): Promise<ResumeClaimRecord | undefined> {
  try {
    return parseClaim(await readFile(claimPath, "utf8"));
  } catch {
    return undefined;
  }
}

async function describeContinueResult(
  runDir: string,
  runResult: { readonly exitCode: number; readonly stdout: string; readonly stderr: string },
): Promise<BackgroundContinueResult> {
  const events = await readEventsForRun(runDir).catch(() => [] as readonly Event[]);
  const resumed = runResult.exitCode === 0;
  const status: ContinueStatus = resumed ? statusFromEvents(events) : "failed";
  const failed = !(resumed && status !== "failed");
  const envelope = failed
    ? (parseMachineErrorEnvelope(runResult.stderr) ?? parseMachineErrorEnvelope(runResult.stdout))
    : undefined;
  const error = failed
    ? (envelope?.message ??
      extractContinueError(runResult.stdout, runResult.stderr) ??
      `trailstep continue exited with code ${runResult.exitCode}.`)
    : undefined;

  return {
    resumed,
    runDir,
    status,
    ...(error === undefined
      ? {}
      : {
          error,
          code: envelope?.code ?? "continue_failed",
          ...(envelope?.details === undefined ? {} : { details: envelope.details }),
        }),
  };
}

async function spawnContinueDetached(options: {
  readonly cliEntry: string;
  readonly runDir: string;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly verifyStartTimeoutMs?: number;
  readonly machineJson?: boolean;
  readonly claim: ResumeClaim;
}): Promise<{
  readonly status: "started" | "failed";
  readonly error?: string;
  readonly code?: string;
  readonly details?: unknown;
}> {
  const eventsPath = join(options.runDir, "events.jsonl");
  const before = await statOrUndefined(eventsPath);
  const lockBefore = await readRunLock(options.runDir);

  let exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  let closed = false;
  let spawnError: Error | undefined;

  const child = spawn(
    process.execPath,
    [
      options.cliEntry,
      "continue",
      options.runDir,
      ...(options.machineJson === true ? ["--machine-json"] : []),
    ],
    {
      cwd: options.cwd,
      env: { ...ambientEnv(), ...options.env },
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      shell: false,
      windowsHide: true,
    },
  );
  const stderrStream = child.stderr;
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  const stderrLimit = 64 * 1024;
  stderrStream?.on("data", (chunk: Buffer | string) => {
    if (stderrBytes >= stderrLimit) {
      return;
    }
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    const remaining = stderrLimit - stderrBytes;
    const slice = buffer.subarray(0, remaining);
    stderrChunks.push(slice);
    stderrBytes += slice.length;
  });
  const capturedStderr = (): string => Buffer.concat(stderrChunks).toString("utf8");
  const detachStderr = (): void => {
    stderrStream?.removeAllListeners("data");
    const unref = (stderrStream as unknown as { unref?: () => void } | null)?.unref;
    if (typeof unref === "function") {
      unref.call(stderrStream);
    }
  };

  let attachPromise: Promise<void> = Promise.resolve();
  child.on("error", (error: Error) => {
    spawnError = error;
  });
  child.on("exit", (code, signal) => {
    exit = { code, signal };
    void attachPromise.then(() => options.claim.release());
  });
  child.on("close", (code, signal) => {
    closed = true;
    exit = { code, signal };
    void attachPromise.then(() => options.claim.release());
  });
  attachPromise = options.claim.attachChild(child.pid).catch(() => undefined);
  await attachPromise;
  child.unref();

  const deadline = Date.now() + (options.verifyStartTimeoutMs ?? defaultVerifyStartTimeoutMs);
  while (Date.now() < deadline) {
    if (spawnError !== undefined) {
      return { status: "failed", error: `Could not start the continue: ${spawnError.message}` };
    }
    const lock = await readRunLock(options.runDir);
    const childOwnsLock = child.pid !== undefined && lock?.pid === child.pid;
    if (childOwnsLock && lock !== undefined && lock.nonce !== lockBefore?.nonce) {
      detachStderr();
      return { status: "started" };
    }
    const after = await statOrUndefined(eventsPath);
    const trailGrew = before === undefined ? after !== undefined : (after?.size ?? 0) > before.size;
    if (trailGrew && childOwnsLock) {
      detachStderr();
      return { status: "started" };
    }
    if (exit !== undefined && closed) {
      return describeEarlyExit(exit, capturedStderr());
    }
    await sleep(Math.max(1, Math.min(verifyPollIntervalMs, deadline - Date.now())));
  }

  if (exit !== undefined) {
    return describeEarlyExit(exit, capturedStderr());
  }
  if (spawnError !== undefined) {
    return { status: "failed", error: `Could not start the continue: ${spawnError.message}` };
  }
  detachStderr();
  return { status: "started" };
}

function describeEarlyExit(
  exit: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  },
  stderr: string,
): {
  readonly status: "started" | "failed";
  readonly error?: string;
  readonly code?: string;
  readonly details?: unknown;
} {
  if (exit.code === 0) {
    return { status: "started" };
  }
  const envelope = parseMachineErrorEnvelope(stderr);
  if (envelope !== undefined) {
    return {
      status: "failed",
      error: envelope.message,
      code: envelope.code,
      ...(envelope.details === undefined ? {} : { details: envelope.details }),
    };
  }
  const how = exit.code === null ? `signal ${exit.signal}` : `code ${exit.code}`;
  return {
    status: "failed",
    code: "continue_failed",
    error: `trailstep continue exited with ${how} before producing new events.`,
  };
}

/**
 * Status derived from the trail, never from CLI prose.
 *
 * The current cycle starts after the latest `workflow.resumed` or
 * `workflow.retryStarted`. A terminal event wins; a cancellation request is
 * not terminal on its own, so while one is pending in the current cycle this
 * never reports waiting.
 */
export function statusFromEvents(events: readonly Event[]): ContinueStatus {
  const cycleEvents = selectCurrentLifecycleCycle(events);
  const terminal = findLifecycleTerminalEvent(cycleEvents);
  if (terminal !== undefined) {
    if (terminal.state === "completed" && isBlockedWorkflowOutput(terminal.event.payload.output)) {
      return "blocked";
    }
    return terminal.state;
  }
  if (cycleEvents.some((entry) => entry.type === "workflow.cancelRequested")) {
    return "running";
  }
  if (listCurrentPendingWaits(events).length > 0) {
    return "waiting";
  }
  return events.length === 0 ? "unknown" : "running";
}

async function statOrUndefined(targetPath: string): Promise<Stats | undefined> {
  try {
    return await stat(targetPath);
  } catch {
    return undefined;
  }
}

function extractContinueError(stdout: string, stderr: string): string | undefined {
  const lines = [...stderr.split("\n"), ...stdout.split("\n")]
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines[0];
}
