import { spawn } from "node:child_process";

import type {
  ManagedCommandRequest,
  ManagedCommandResult,
  ManagedProcessHandle,
  ManagedProcessOutput,
} from "../../../../../contracts/process/process.types.js";
import { terminateChildProcessTree } from "./child-process-termination.js";
import { trackLiveChild } from "./live-children.js";

/** Default wall-clock budget for one managed command. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Default retained characters per captured stream. */
const DEFAULT_MAX_BUFFER = 200_000;

/** Marker inserted where the middle of a truncated stream was dropped. */
const TRUNCATION_MARKER = "\n… [truncated] …\n";

/** How long to wait for stdio `close` after the direct child's `exit` event. */
const EXIT_CLOSE_GRACE_MS = 100;

/** Hard bound for terminate() so cleanup can never hang forever. */
const TERMINATE_BUDGET_MS = 5_000;

/** Tighter per-phase budget passed to the shared tree-termination helper. */
const TERMINATE_TREE_OPTIONS = { gracefulTimeoutMs: 1_000, timeoutMs: 2_000 } as const;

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

function emptyOutput(): ManagedProcessOutput {
  return { stdout: "", stderr: "", output: "", truncated: false };
}

function waitWithTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, ms));
    timer.unref?.();
    promise.then(finish, finish);
  });
}

/**
 * Spawns one argv command (no shell) without waiting for completion. The
 * returned handle owns output capture, timeout/abort tree termination and
 * explicit process-group termination, all delegating the kill to the shared
 * `terminateChildProcessTree` helper so process cleanup has one home.
 */
export function startManagedProcess(request: ManagedCommandRequest): ManagedProcessHandle {
  const [command, ...args] = request.argv;
  if (command === undefined || command.length === 0) {
    throw new Error("runManagedCommand requires a non-empty argv array.");
  }
  if (request.signal?.aborted === true) {
    return {
      pid: undefined,
      exited: true,
      readOutput: emptyOutput,
      waitForExit: async () => abortedResult(),
      terminate: async () => undefined,
    };
  }

  const maxBuffer = normalizeMaxBuffer(request.maxBuffer);
  const stdout = new BoundedText(maxBuffer);
  const stderr = new BoundedText(maxBuffer);
  const combined = new BoundedText(maxBuffer);
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = request.env === undefined ? undefined : normalizeEnv(request.env);

  const child = spawn(command, args, {
    cwd: request.cwd,
    ...(env === undefined ? {} : { env }),
    shell: false,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const untrack = trackLiveChild(child);
  let settled = false;
  let exited = false;
  let timedOut = false;
  let aborted = false;
  let termination: Promise<void> | undefined;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;
  let exitInfo:
    | { readonly code: number | null; readonly signal: NodeJS.Signals | null }
    | undefined;
  let untracked = false;
  let resolveExit: ((result: ManagedCommandResult) => void) | undefined;
  let rejectExit: ((error: unknown) => void) | undefined;
  const exitPromise = new Promise<ManagedCommandResult>((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });
  // Avoid unhandled rejection noise when a caller only awaits terminate().
  exitPromise.catch(() => undefined);

  const terminateInternal = (): Promise<void> => {
    termination ??= terminateChildProcessTree(child, TERMINATE_TREE_OPTIONS).catch(() => undefined);
    return termination;
  };

  const stopControls = (): void => {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
    request.signal?.removeEventListener("abort", onAbort);
  };

  const untrackChild = (): void => {
    if (!untracked) {
      untracked = true;
      untrack();
    }
  };

  const finalizeExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (settled) {
      return;
    }
    settled = true;
    exited = true;
    stopControls();
    if (closeGraceTimer !== undefined) {
      clearTimeout(closeGraceTimer);
      closeGraceTimer = undefined;
    }
    untrackChild();
    const resolveWithResult = (): void => {
      resolveExit?.({
        exitCode: code,
        signal,
        timedOut,
        aborted,
        stdout: stdout.text(),
        stderr: stderr.text(),
        output: combined.text(),
        truncated: stdout.isTruncated || stderr.isTruncated || combined.isTruncated,
      });
    };
    if (termination !== undefined) {
      void waitWithTimeout(termination, TERMINATE_BUDGET_MS).then(resolveWithResult);
    } else {
      resolveWithResult();
    }
  };

  const onAbort = (): void => {
    if (settled) {
      return;
    }
    aborted = true;
    void terminateInternal();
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
      void terminateInternal();
    }, timeoutMs);
    timeoutTimer.unref?.();
  }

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
    exited = true;
    stopControls();
    if (closeGraceTimer !== undefined) {
      clearTimeout(closeGraceTimer);
      closeGraceTimer = undefined;
    }
    untrackChild();
    rejectExit?.(error);
  });
  child.once("exit", (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
    stopControls();
    if (settled || closeGraceTimer !== undefined) {
      return;
    }
    // A descendant that inherited our stdio keeps `close` pending forever.
    // Wait only briefly for buffered output, then settle on the direct child's
    // exit so waitForExit()/terminate() can never hang on the survivor.
    closeGraceTimer = setTimeout(() => {
      closeGraceTimer = undefined;
      child.stdout?.destroy();
      child.stderr?.destroy();
      finalizeExit(code, signal);
    }, EXIT_CLOSE_GRACE_MS);
    closeGraceTimer.unref?.();
  });
  child.once("close", (code, signal) => {
    finalizeExit(exitInfo?.code ?? code, exitInfo?.signal ?? signal);
  });

  return {
    get pid(): number | undefined {
      return child.pid;
    },
    get exited(): boolean {
      return exited;
    },
    readOutput(): ManagedProcessOutput {
      return {
        stdout: stdout.text(),
        stderr: stderr.text(),
        output: combined.text(),
        truncated: stdout.isTruncated || stderr.isTruncated || combined.isTruncated,
      };
    },
    waitForExit(): Promise<ManagedCommandResult> {
      return exitPromise;
    },
    async terminate(): Promise<void> {
      const deadline = Date.now() + TERMINATE_BUDGET_MS;
      await waitWithTimeout(terminateInternal(), TERMINATE_BUDGET_MS);
      const remaining = Math.max(0, deadline - Date.now());
      await waitWithTimeout(
        exitPromise.then(
          () => undefined,
          () => undefined,
        ),
        remaining,
      );
    },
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
  const handle = startManagedProcess(request);
  return await handle.waitForExit();
}
