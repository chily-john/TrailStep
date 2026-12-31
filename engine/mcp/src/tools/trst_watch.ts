/**
 * trst_watch and trst_list_runs — thin MCP wrappers over the CLI watch and
 * fleet-observation machine contracts.
 *
 * All state classification, wait extraction, cursor persistence, timeout and
 * progress-cadence logic live in `@trailstep/cli` (backed by `@trailstep/core`).
 * This wrapper only maps MCP arguments to CLI argv, spawns the CLI (`watch
 * <runId> --json ...`), forwards advisory `--progress-jsonl` stderr lines as
 * progress callbacks when the client supplied a progress token, and returns the
 * CLI's bare JSON snapshot. Crashed/unknown watch exit codes (2/3) carry normal
 * structured snapshots, not protocol failures; genuine CLI failures map to the
 * shared error envelope.
 */

import { runCliJson } from "./cli_spawn.js";
import { type ErrorEnvelope, errorEnvelope, ToolReportError } from "./tool_result.js";

export type TrstWatchVerbosity = "brief" | "normal" | "full";

export type TrstWatchWaitFor = "attention" | "terminal";

export type TrstWatchRunState = "started" | "in-progress" | "waiting" | "terminal" | "crashed";

export interface TrstWatchParams {
  /** Run name or run id to observe. */
  readonly runId: string;
  /** Byte offset into `events.jsonl` to resume from; overrides the persisted cursor. */
  readonly cursor?: number;
  /** Output verbosity; default is brief (CLI default for machine output). */
  readonly verbosity?: TrstWatchVerbosity;
  /** Requested blocking budget in ms; 0 means a single-shot snapshot. Defaults to 240 minutes. */
  readonly maxWaitMs?: number;
  /** "attention" (default) stops on waiting; "terminal" blocks through waiting and newly appended events. */
  readonly waitFor?: TrstWatchWaitFor;
}

export interface TrstWatchOptions {
  /** Project directory used as the spawned CLI working directory. */
  readonly cwd?: string;
  /** Environment overrides for the spawned CLI (merged over process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit CLI entry path (highest precedence). */
  readonly cliEntry?: string;
  /** Home directory override passed to spawned CLI discovery (HOME/USERPROFILE). */
  readonly homeDir?: string;
  /** Whether to spawn the CLI with `--progress-jsonl` and parse progress lines. */
  readonly progress?: boolean;
  /** Receives parsed advisory progress lines from CLI stderr. */
  readonly onProgress?: (progress: TrstWatchProgress) => void;
  /** Test seam forwarded to the CLI progress cadence via env. */
  readonly progressIntervalMs?: number;
  /** Aborts the spawned CLI and returns a structured `aborted` failure. */
  readonly signal?: AbortSignal;
}

/** One advisory progress line emitted by `trailstep watch --progress-jsonl`. */
export interface TrstWatchProgress {
  readonly type: "progress";
  readonly state: TrstWatchRunState;
  readonly lastEventType?: string;
  readonly step?: string;
  readonly elapsedMs: number;
}

/** Backward-compatible alias for the progress payload shape. */
export type TrstWatchProgressEvent = TrstWatchProgress;

export interface TrstWatchWait {
  readonly waitId: string;
  readonly stepId?: string;
  readonly branchId: string;
  readonly question?: string;
  readonly answerFile?: string;
  readonly schema?: unknown;
}

export interface TrstWatchFailure {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export type TrstWatchCrashCode = "no-live-process" | "unknown-run-state";

export interface TrstWatchCrash {
  readonly reason: string;
  readonly code: TrstWatchCrashCode;
  /** Lock owner pid when a readable run.lock exists. */
  readonly ownerPid?: number;
  /**
   * Whether the lock owner pid was alive at classification time. This is a
   * point-in-time probe, so pid reuse can misreport a stale owner as alive.
   */
  readonly ownerAlive?: boolean;
}

export interface TrstWatchDigestEntry {
  readonly type: string;
  readonly stepId?: string;
  readonly message?: string;
}

export interface TrstWatchResult {
  readonly state: TrstWatchRunState;
  readonly runId: string;
  readonly sinceCursor: number;
  readonly cursor: number;
  readonly timedOut: boolean;
  readonly lastEventType?: string;
  readonly step?: string;
  readonly requestedWaitMs: number;
  readonly effectiveWaitMs: number;
  readonly truncated?: boolean;
  readonly output?: unknown;
  readonly failure?: TrstWatchFailure;
  readonly waits?: readonly TrstWatchWait[];
  readonly crash?: TrstWatchCrash;
  readonly digest?: readonly TrstWatchDigestEntry[];
  readonly lines?: readonly string[];
}

const validStates: readonly TrstWatchRunState[] = [
  "started",
  "in-progress",
  "waiting",
  "terminal",
  "crashed",
];

function usageError(message: string): ToolReportError {
  return new ToolReportError(errorEnvelope("usage_error", message) as ErrorEnvelope);
}

function parseProgressLine(line: string): TrstWatchProgress | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as { readonly type?: unknown }).type !== "progress"
  ) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.state !== "string" ||
    !validStates.includes(record.state as TrstWatchRunState) ||
    typeof record.elapsedMs !== "number" ||
    !Number.isFinite(record.elapsedMs) ||
    record.elapsedMs < 0
  ) {
    return undefined;
  }
  const lastEventType = record.lastEventType;
  const step = record.step;
  return {
    type: "progress",
    state: record.state as TrstWatchRunState,
    ...(typeof lastEventType === "string" && lastEventType.length > 0 ? { lastEventType } : {}),
    ...(typeof step === "string" && step.length > 0 ? { step } : {}),
    elapsedMs: record.elapsedMs,
  };
}

/**
 * Watch a run through the CLI machine contract. Accepts either a params object
 * or a bare runId string for callers that pass the run id positionally.
 */
export async function trst_watch(
  params?: TrstWatchParams | string,
  options: TrstWatchOptions = {},
): Promise<TrstWatchResult> {
  const resolved: Partial<TrstWatchParams> =
    typeof params === "string" ? { runId: params } : (params ?? {});
  const runId =
    typeof resolved.runId === "string" && resolved.runId.trim().length > 0
      ? resolved.runId.trim()
      : undefined;
  if (runId === undefined) {
    throw usageError("trst_watch: `runId` must be a non-empty string.");
  }
  if (resolved.verbosity !== undefined && !isVerbosity(resolved.verbosity)) {
    throw usageError("trst_watch: `verbosity` must be brief, normal, or full.");
  }
  if (resolved.waitFor !== undefined && !isWaitFor(resolved.waitFor)) {
    throw usageError('trst_watch: `waitFor` must be "attention" or "terminal".');
  }
  if (resolved.cursor !== undefined && !isNonNegativeInteger(resolved.cursor)) {
    throw usageError("trst_watch: `cursor` must be a non-negative integer byte offset.");
  }
  if (resolved.maxWaitMs !== undefined && !isNonNegativeInteger(resolved.maxWaitMs)) {
    throw usageError("trst_watch: `maxWaitMs` must be a non-negative integer.");
  }

  const args = ["watch", runId, "--json", "--verbosity", resolved.verbosity ?? "brief"];
  if (resolved.cursor !== undefined) {
    args.push("--cursor", String(resolved.cursor));
  }
  if (resolved.maxWaitMs !== undefined) {
    args.push("--max-wait-ms", String(resolved.maxWaitMs));
  }
  if (resolved.waitFor !== undefined) {
    args.push("--wait-for", resolved.waitFor);
  }
  const progress = options.progress === true;
  if (progress) {
    args.push("--progress-jsonl");
  }

  const env: Record<string, string | undefined> = { ...(options.env ?? {}) };
  if (
    progress &&
    typeof options.progressIntervalMs === "number" &&
    Number.isFinite(options.progressIntervalMs) &&
    options.progressIntervalMs > 0
  ) {
    env.TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS = String(Math.trunc(options.progressIntervalMs));
  }
  const onStderrLine =
    progress && options.onProgress !== undefined
      ? (line: string): void => {
          const progressLine = parseProgressLine(line);
          if (progressLine === undefined) {
            return;
          }
          try {
            options.onProgress?.(progressLine);
          } catch {
            // Progress is advisory; never let an observer fail the watch.
          }
        }
      : undefined;

  const payload = await runCliJson({
    args,
    cwd: options.cwd ?? process.cwd(),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    acceptedExitCodes: [2, 3],
    ...(onStderrLine === undefined ? {} : { onStderrLine }),
  });
  return payload as unknown as TrstWatchResult;
}

export interface TrstListRunsOptions {
  readonly all?: boolean;
  /** Project directory used as the spawned CLI working directory. */
  readonly cwd?: string;
  /** Environment overrides for the spawned CLI (merged over process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit CLI entry path (highest precedence). */
  readonly cliEntry?: string;
  /** Home directory override passed to spawned CLI discovery (HOME/USERPROFILE). */
  readonly homeDir?: string;
}

/** Thin MCP wrapper over `trailstep ps --json`: one non-blocking fleet snapshot. */
export async function trstListRuns(
  options: TrstListRunsOptions = {},
): Promise<Record<string, unknown>> {
  const args = ["ps", "--json"];
  if (options.all === true) {
    args.push("--all");
  }
  return await runCliJson({
    args,
    cwd: options.cwd ?? process.cwd(),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
}

function isVerbosity(value: unknown): value is TrstWatchVerbosity {
  return value === "brief" || value === "normal" || value === "full";
}

function isWaitFor(value: unknown): value is TrstWatchWaitFor {
  return value === "attention" || value === "terminal";
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
