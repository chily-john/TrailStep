/**
 * MCP trst_resume tool.
 *
 * Adapter over the real TrailStep continue path: the tool resolves the run
 * directory with the same helpers the CLI uses, then delegates to the CLI
 * `continue` command entry (the same code path `trailstep continue <run>`
 * executes, which itself drives core runWorkflow continue:{runDir}). It never
 * fabricates a {resumed:true} result without the continue machinery running.
 *
 * The continue is started **detached** and the tool returns as soon as the
 * continue has demonstrably begun: a continue re-enters the whole workflow and
 * spawns agents, so awaiting it inside the MCP request outlived the client's
 * transport timeout, and a retrying agent then started a SECOND continue
 * process on the same run directory. `status` is derived from the run's parsed
 * event trail (never from human-readable CLI prose, whose wording can change).
 *
 * Only one continue may drive a run at a time. Before spawning, resume checks
 * the durable run lock for a live owner and takes a short-lived per-run resume
 * claim (an atomic link-created file in tmp, owned by this process and then by
 * the spawned child). A second resume — concurrent in this process, in another
 * MCP server, or after a lock was acquired by another continue — attaches to
 * the running work with `status: "already-running"` and never spawns a duplicate.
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

import { resolveCliEntry, TRAILSTEP_CLI_ENTRY_ENV } from "./cli-entry.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export { resolveCliEntry };

type ContinueStatus =
  | "completed"
  | "waiting"
  | "cancelled"
  | "failed"
  | "running"
  | "unknown"
  | "already-running";

export interface TrstResumeOptions {
  /** Run name (under the runs root) or run directory path. */
  readonly runId: string;
  /** Execution cwd for run-directory and workflow resolution. Defaults to process.cwd(). */
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  /**
   * Injectable continue runner (test seam). An injected runner is awaited to
   * completion — its result is all the tool has to go on — while the default
   * path starts a detached `trailstep continue` and returns once it began.
   */
  readonly runner?: ContinueRunner;
  /** Bound (ms) for the post-spawn verification that the continue started. Defaults to 2000. */
  readonly verifyStartTimeoutMs?: number;
}

export interface TrstResumeResult {
  readonly resumed: boolean;
  readonly runDir?: string;
  readonly status?: ContinueStatus;
  /** True when the continue is still executing in the background; poll trst_watch. */
  readonly background?: boolean;
  /** True when a live continue already owns the run; no child was spawned. */
  readonly alreadyRunning?: boolean;
  readonly error?: string;
}

export interface ContinueRunnerOptions {
  readonly cliEntry: string;
  readonly runDir: string;
  readonly cwd: string;
  /** Caller-provided env, merged over process.env by the detached spawn. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface ContinueRunnerResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type ContinueRunner = (options: ContinueRunnerOptions) => Promise<ContinueRunnerResult>;

const defaultVerifyStartTimeoutMs = 2_000;
const verifyPollIntervalMs = 50;

export async function trstResume(options: TrstResumeOptions): Promise<TrstResumeResult> {
  const invocationCwd = options.cwd ?? process.cwd();
  // Match trst_watch and run_workflow: when no explicit env is passed, honor
  // the process environment (TRAILSTEP_RUNS_ROOT / TRAILSTEP_PROJECT_ROOT).
  const env = options.env ?? process.env;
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
      error: error instanceof Error ? error.message : String(error),
    };
  }

  // A run directory without events cannot be continued; report instead of
  // spawning a doomed continue process.
  let events: readonly Event[];
  try {
    events = await readEventsForRun(resolvedRun.runDir);
  } catch (error) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const startedEvent = events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      error: `Run has no workflow.started event: ${resolvedRun.runDir}`,
    };
  }

  // The `TRAILSTEP_CLI_ENTRY` override must also be honored when the tool is
  // called without an explicit env (the MCP server passes none): operators
  // configure it in the server's process environment.
  const cliEntry = resolveCliEntry(env);
  if (!cliEntry) {
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      error: `Could not resolve the @trailstep/cli entry; set ${TRAILSTEP_CLI_ENTRY_ENV}.`,
    };
  }

  // A live continue already holds the run lock: attach to it and never spawn
  // a second process for the same run.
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
      // Test seam: keep the injected runner fully blocking in behaviour, so the
      // existing tests keep testing what they were written to test.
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
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (started.status === "failed") {
    await claim.release();
    return {
      resumed: false,
      runDir: resolvedRun.runDir,
      status: "failed",
      ...(started.error === undefined ? {} : { error: started.error }),
    };
  }

  // The continue is running (or already finished). Status is derived from the
  // whole run trail (run-global), not only events this resume appended, so it
  // reports the run's current state instead of scraping stdout.
  const after = await readEventsForRun(resolvedRun.runDir).catch(() => [] as readonly Event[]);
  const status = statusFromEvents(after);
  return {
    resumed: true,
    runDir: resolvedRun.runDir,
    status,
    ...(status === "running" ? { background: true } : {}),
  };
}

/** Whether a live process currently owns the run lock. */
async function runHasLiveOwner(runDir: string): Promise<boolean> {
  const observation = await observeRunLock(runDir);
  return observation.status === "observed" && observation.owner === "live";
}

function alreadyRunningResult(runDir: string): TrstResumeResult {
  return {
    resumed: true,
    runDir,
    status: "already-running",
    background: true,
    alreadyRunning: true,
  };
}

interface ResumeClaim {
  /** Record the spawned child's pid so liveness follows the continue, not the server. */
  readonly attachChild: (pid: number | undefined) => Promise<void>;
  /** Remove the claim when it still belongs to this acquisition. */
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

/** The claim window before the child pid is recorded (spawn/verification start). */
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

/**
 * Take the per-run resume claim atomically, or return `undefined` when another
 * resume owns it (or its continue is still alive). `link()` is the atomic
 * publish: a reader can never observe a partially written claim.
 */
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

/**
 * Map a **blocking** continue result to a resume result.
 *
 * Used by the injected-runner seam (and available for callers that ran the
 * continue themselves). `status` comes from the run's parsed event trail, never
 * from CLI prose; the prose is consulted only to surface the CLI's own error
 * text when the continue failed.
 */
async function describeContinueResult(
  runDir: string,
  runResult: ContinueRunnerResult,
): Promise<TrstResumeResult> {
  const events = await readEventsForRun(runDir).catch(() => [] as readonly Event[]);
  const resumed = runResult.exitCode === 0;
  const status: ContinueStatus = resumed ? statusFromEvents(events) : "failed";
  const error =
    resumed && status !== "failed"
      ? undefined
      : (extractContinueError(runResult.stdout, runResult.stderr) ??
        `trailstep continue exited with code ${runResult.exitCode}.`);

  return {
    resumed,
    runDir,
    status,
    ...(error === undefined ? {} : { error }),
  };
}

/**
 * Starts `trailstep continue` in the background and returns as soon as the continue has
 * demonstrably begun. The previous implementation awaited the whole continue, which took
 * minutes and outlived the MCP client's transport timeout — so the calling agent retried and a
 * second process drove the same run directory.
 *
 * Progress evidence is attributed to the spawned child: the run lock now held by its pid
 * with a new nonce, or trail growth while the child holds the lock. The per-run resume
 * claim blocks concurrent MCP resumes but not external CLI writers, so an unrelated writer
 * cannot make this call report started early. A child that already exited is decisive:
 * exit code 0 means the continue ran to completion, a non-zero code means it failed.
 */
async function spawnContinueDetached(options: {
  readonly cliEntry: string;
  readonly runDir: string;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly verifyStartTimeoutMs?: number;
  readonly claim: ResumeClaim;
}): Promise<{ readonly status: "started" | "failed"; readonly error?: string }> {
  const eventsPath = join(options.runDir, "events.jsonl");
  const before = await statOrUndefined(eventsPath);
  const lockBefore = await readRunLock(options.runDir);

  let exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  let spawnError: Error | undefined;

  const child = spawn(process.execPath, [options.cliEntry, "continue", options.runDir], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: "ignore",
    detached: true,
    shell: false,
    windowsHide: true,
  });
  let attachPromise: Promise<void> = Promise.resolve();
  child.on("error", (error: Error) => {
    spawnError = error;
  });
  child.on("exit", (code, signal) => {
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
    // Progress is attributed to the spawned child: a new lock nonce held by
    // its pid, or trail growth while it owns the lock.
    const lock = await readRunLock(options.runDir);
    const childOwnsLock = child.pid !== undefined && lock?.pid === child.pid;
    if (childOwnsLock && lock !== undefined && lock.nonce !== lockBefore?.nonce) {
      return { status: "started" };
    }
    const after = await statOrUndefined(eventsPath);
    const trailGrew = before === undefined ? after !== undefined : (after?.size ?? 0) > before.size;
    if (trailGrew && childOwnsLock) {
      return { status: "started" };
    }
    if (exit !== undefined) {
      return describeEarlyExit(exit);
    }
    await sleep(Math.max(1, Math.min(verifyPollIntervalMs, deadline - Date.now())));
  }

  if (exit !== undefined) {
    return describeEarlyExit(exit);
  }
  if (spawnError !== undefined) {
    return { status: "failed", error: `Could not start the continue: ${spawnError.message}` };
  }
  // No observable progress and no exit: the continue is alive but slow to start
  // (module load, workflow discovery). Report it as started rather than failing
  // a run that is probably fine.
  return { status: "started" };
}

/**
 * Classify a detached continue that already exited inside the verification window: exit code 0
 * means it ran to completion (the trail is authoritative for the resulting status), a non-zero
 * code means it failed before producing any new events.
 */
function describeEarlyExit(exit: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}): { readonly status: "started" | "failed"; readonly error?: string } {
  if (exit.code === 0) {
    return { status: "started" };
  }
  const how = exit.code === null ? `signal ${exit.signal}` : `code ${exit.code}`;
  return {
    status: "failed",
    error: `trailstep continue exited with ${how} before producing new events.`,
  };
}

/**
 * Status derived from the trail, never from CLI prose.
 *
 * This is the resume vocabulary (`running` / `waiting` / terminal), not the
 * full evidence state: an open run is "running" because its current lifecycle
 * cycle has no terminal event yet. That says nothing about whether a continue
 * process is still alive — the caller follows up with `trst_watch`, whose
 * classifier reports a live owner, a crash, or `unknown` from the real
 * artifacts.
 *
 * The current cycle starts after the latest `workflow.resumed` or
 * `workflow.retryStarted`. A terminal event wins; a cancellation request is
 * **not** terminal on its own, so while one is pending in the current cycle
 * this never reports waiting (answering a wait would discard the request). A
 * request superseded by a reopen is ignored.
 */
export function statusFromEvents(events: readonly Event[]): ContinueStatus {
  const cycleEvents = selectCurrentLifecycleCycle(events);
  const terminal = findLifecycleTerminalEvent(cycleEvents);
  if (terminal !== undefined) {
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
