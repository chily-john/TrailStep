import { spawn } from "node:child_process";

/** Default upper bound for one spawned CLI invocation. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Maximum characters kept per output stream before appending a truncation marker. */
const DEFAULT_MAX_OUTPUT_CHARS = 200_000;

const KILL_GRACE_MS = 200;

/** Options for spawning a built CLI entry as a child process. */
export interface RunSpawnedCliOptions {
  /** Path to the built CLI entrypoint (for example `engine/cli/dist/index.js`). */
  readonly cliEntry: string;
  /** CLI arguments passed after the entry path. */
  readonly args: readonly string[];
  /** Working directory for the child. */
  readonly cwd: string;
  /**
   * Complete child environment. When omitted the child inherits
   * `process.env`; pass an explicit value for isolated runs.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Bounded wall-clock timeout in milliseconds; defaults to 30 seconds. */
  readonly timeoutMs?: number;
  /** Parse stdout as one JSON document; invalid JSON rejects with `invalid_json`. */
  readonly json?: boolean;
}

/** Result of one completed spawned CLI invocation. */
export interface RunSpawnedCliResult {
  readonly code: number | null;
  readonly signal?: NodeJS.Signals;
  readonly stdout: string;
  readonly stderr: string;
  readonly json?: unknown;
}

export type SpawnedCliFailureReason = "spawn_failed" | "timeout" | "invalid_json";

/** Structured failure for a spawned CLI that did not complete normally. */
export class SpawnedCliError extends Error {
  readonly reason: SpawnedCliFailureReason;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;

  constructor(options: {
    readonly reason: SpawnedCliFailureReason;
    readonly message: string;
    readonly stdout: string;
    readonly stderr: string;
    readonly code?: number | null;
    readonly cause?: unknown;
  }) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SpawnedCliError";
    this.reason = options.reason;
    this.stdout = options.stdout;
    this.stderr = options.stderr;
    this.code = options.code ?? null;
  }
}

interface BoundedStream {
  text: string;
  truncated: boolean;
}

function appendBounded(stream: BoundedStream, chunk: string): void {
  if (stream.truncated) {
    return;
  }
  const remaining = DEFAULT_MAX_OUTPUT_CHARS - stream.text.length;
  if (chunk.length <= remaining) {
    stream.text += chunk;
    return;
  }
  stream.text += chunk.slice(0, Math.max(0, remaining));
  stream.text += "\n… [truncated]";
  stream.truncated = true;
}

function childEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): NodeJS.ProcessEnv {
  if (env === undefined) {
    return process.env;
  }
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function signalProcessTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) {
    return;
  }
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // The process group may already be gone; fall through to the direct pid.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // The child already exited.
  }
}

/**
 * Spawn `node <cliEntry> ...args` with a bounded timeout and bounded captured
 * output. Uses a detached process group on POSIX so a timeout also terminates
 * descendants; failures reject with a structured {@link SpawnedCliError}.
 */
export async function runSpawnedCli(options: RunSpawnedCliOptions): Promise<RunSpawnedCliResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const stdout: BoundedStream = { text: "", truncated: false };
  const stderr: BoundedStream = { text: "", truncated: false };
  const detached = process.platform !== "win32";

  return await new Promise<RunSpawnedCliResult>((resolvePromise, rejectPromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, [options.cliEntry, ...options.args], {
        cwd: options.cwd,
        env: childEnv(options.env),
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached,
        windowsHide: true,
      });
    } catch (error) {
      rejectPromise(
        new SpawnedCliError({
          reason: "spawn_failed",
          message: `Could not spawn CLI: ${error instanceof Error ? error.message : String(error)}`,
          stdout: "",
          stderr: "",
          cause: error,
        }),
      );
      return;
    }

    let settled = false;
    let timedOut = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      signalProcessTree(child.pid, "SIGTERM");
      forceKillTimer = setTimeout(() => {
        signalProcessTree(child.pid, "SIGKILL");
      }, KILL_GRACE_MS);
      forceKillTimer.unref();
    }, timeoutMs);
    timeoutTimer.unref();

    const clearTimers = (): void => {
      clearTimeout(timeoutTimer);
      if (forceKillTimer !== undefined) {
        clearTimeout(forceKillTimer);
      }
    };

    const finish = (
      outcome:
        | {
            readonly kind: "close";
            readonly code: number | null;
            readonly signal: NodeJS.Signals | null;
          }
        | { readonly kind: "error"; readonly error: Error },
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();

      if (outcome.kind === "error") {
        rejectPromise(
          new SpawnedCliError({
            reason: "spawn_failed",
            message: `Could not spawn CLI: ${outcome.error.message}`,
            stdout: stdout.text,
            stderr: stderr.text,
            cause: outcome.error,
          }),
        );
        return;
      }
      if (timedOut) {
        rejectPromise(
          new SpawnedCliError({
            reason: "timeout",
            message: `Spawned CLI timed out after ${timeoutMs}ms`,
            stdout: stdout.text,
            stderr: stderr.text,
            code: outcome.code,
          }),
        );
        return;
      }

      if (options.json === true) {
        try {
          const json: unknown = JSON.parse(stdout.text.trim());
          resolvePromise({
            code: outcome.code,
            ...(outcome.signal === null ? {} : { signal: outcome.signal }),
            stdout: stdout.text,
            stderr: stderr.text,
            json,
          });
        } catch (error) {
          rejectPromise(
            new SpawnedCliError({
              reason: "invalid_json",
              message: `Spawned CLI stdout is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
              stdout: stdout.text,
              stderr: stderr.text,
              code: outcome.code,
              cause: error,
            }),
          );
        }
        return;
      }

      resolvePromise({
        code: outcome.code,
        ...(outcome.signal === null ? {} : { signal: outcome.signal }),
        stdout: stdout.text,
        stderr: stderr.text,
      });
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => appendBounded(stdout, chunk));
    child.stderr?.on("data", (chunk: string) => appendBounded(stderr, chunk));
    child.once("error", (error) => finish({ kind: "error", error }));
    child.once("close", (code, signal) => finish({ kind: "close", code, signal }));
  });
}
