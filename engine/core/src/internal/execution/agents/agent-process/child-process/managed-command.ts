import { spawn } from "node:child_process";

import type {
  ManagedCommandRequest,
  ManagedCommandResult,
} from "../../../../../contracts/process/process.types.js";
import { terminateChildProcessTree } from "./child-process-termination.js";
import { trackLiveChild } from "./live-children.js";

/** Default wall-clock budget for one managed command. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Default retained characters per captured stream. */
const DEFAULT_MAX_BUFFER = 200_000;

/** Marker inserted where the middle of a truncated stream was dropped. */
const TRUNCATION_MARKER = "\n… [truncated] …\n";

/**
 * Streaming capture that keeps the head and tail of a stream while bounding
 * memory to roughly `max` characters. Before the cap is crossed it keeps the
 * whole text; once crossed it retains the first half and a rolling tail of the
 * last half, with a marker between them.
 */
class BoundedText {
  private head = "";
  private tail = "";
  private truncated = false;
  private total = 0;
  private readonly max: number;
  private readonly marker: string;
  private readonly headBudget: number;
  private readonly tailBudget: number;

  constructor(max: number) {
    this.max = max;
    // The truncation marker counts against the budget; budgets at or below the
    // marker length degrade to a bounded head slice without a marker, matching
    // the flows command-output truncation behavior.
    this.marker = max > TRUNCATION_MARKER.length ? TRUNCATION_MARKER : "";
    const contentBudget = Math.max(0, max - this.marker.length);
    this.headBudget = this.marker.length === 0 ? max : Math.floor(contentBudget / 2);
    this.tailBudget = this.marker.length === 0 ? 0 : contentBudget - this.headBudget;
  }

  append(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }
    this.total += chunk.length;
    if (!this.truncated) {
      if (this.total <= this.max) {
        this.head += chunk;
        return;
      }
      const combined = this.head + chunk;
      this.truncated = true;
      this.head = combined.slice(0, this.headBudget);
      this.tail = this.tailBudget === 0 ? "" : combined.slice(-this.tailBudget);
      return;
    }
    if (this.tailBudget === 0) {
      return;
    }
    this.tail = (this.tail + chunk).slice(-this.tailBudget);
  }

  text(): string {
    if (!this.truncated) {
      return this.head;
    }
    return `${this.head}${this.marker}${this.tail}`;
  }

  get isTruncated(): boolean {
    return this.truncated;
  }
}

function normalizeMaxBuffer(maxBuffer: number | undefined): number {
  if (maxBuffer === undefined || !Number.isFinite(maxBuffer) || maxBuffer < 0) {
    return DEFAULT_MAX_BUFFER;
  }
  return Math.floor(maxBuffer);
}

function normalizeEnv(env: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function abortedResult(): ManagedCommandResult {
  return {
    exitCode: null,
    signal: null,
    timedOut: false,
    aborted: true,
    stdout: "",
    stderr: "",
    output: "",
    truncated: false,
  };
}

/**
 * Spawns one argv command (no shell) in `cwd`, captures bounded stdout/stderr
 * and combined output, and enforces timeout/abort by terminating the whole
 * child process tree through the shared termination helper. A non-zero exit,
 * timeout or abort resolves with flags; a spawn failure rejects.
 */
export async function runManagedCommand(
  request: ManagedCommandRequest,
): Promise<ManagedCommandResult> {
  const [command, ...args] = request.argv;
  if (command === undefined || command.length === 0) {
    throw new Error("runManagedCommand requires a non-empty argv array.");
  }
  if (request.signal?.aborted === true) {
    return abortedResult();
  }

  const maxBuffer = normalizeMaxBuffer(request.maxBuffer);
  const stdout = new BoundedText(maxBuffer);
  const stderr = new BoundedText(maxBuffer);
  const combined = new BoundedText(maxBuffer);
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = request.env === undefined ? undefined : normalizeEnv(request.env);

  return await new Promise<ManagedCommandResult>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: request.cwd,
        ...(env === undefined ? {} : { env }),
        shell: false,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }

    const untrack = trackLiveChild(child);
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let termination: Promise<void> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (): Promise<void> => {
      termination ??= terminateChildProcessTree(child).catch(() => undefined);
      return termination;
    };

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      aborted = true;
      void terminate();
    };

    if (request.signal !== undefined) {
      request.signal.addEventListener("abort", onAbort, { once: true });
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        timedOut = true;
        void terminate();
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    const cleanup = (): void => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      request.signal?.removeEventListener("abort", onAbort);
      untrack();
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout.append(chunk);
      combined.append(chunk);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr.append(chunk);
      combined.append(chunk);
    });

    child.once("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    });
    child.once("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      void (async () => {
        if (termination !== undefined) {
          await termination;
        }
        resolve({
          exitCode: code,
          signal,
          timedOut,
          aborted,
          stdout: stdout.text(),
          stderr: stderr.text(),
          output: combined.text(),
          truncated: stdout.isTruncated || stderr.isTruncated || combined.isTruncated,
        });
      })();
    });
  });
}
