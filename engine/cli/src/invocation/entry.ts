import { realpathSync } from "node:fs";
import nodeProcess from "node:process";
import { main } from "./invocation.js";
import type { AmbientProcess } from "./invocation.types.js";

declare const process: AmbientProcess;

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\/?([A-Za-z]:)/u, "/$1");
}

function resolveInvokedScriptRealPath(invokedScriptPath: string | undefined): string | undefined {
  if (invokedScriptPath === undefined) {
    return undefined;
  }
  try {
    return realpathSync(invokedScriptPath);
  } catch {
    // Fall back to the invoked path when it cannot be resolved.
    return invokedScriptPath;
  }
}

/**
 * Runs the CLI only when this package's `dist/index.js` is the invoked script.
 * `bin` and the package `exports` both resolve to `dist/index.js`, so importing
 * the package must stay side-effect free; the basename comparison is what
 * distinguishes "imported" from "invoked".
 */
export function runIfMain(): void {
  const invokedScriptPath = process?.argv[1];
  const resolvedInvokedScriptPath = resolveInvokedScriptRealPath(invokedScriptPath);
  const metaPathNormalized = normalizePath(import.meta.url);
  const metaBasename = metaPathNormalized.split("/").pop() ?? "";
  const scriptBasename =
    normalizePath(resolvedInvokedScriptPath || "")
      .split("/")
      .pop() ?? "";

  if (
    invokedScriptPath &&
    resolvedInvokedScriptPath &&
    metaBasename === scriptBasename &&
    metaBasename === "index.js"
  ) {
    // A run that dies without writing a terminal event leaves every observer reporting
    // "in progress" forever. These handlers cannot recover the run, but they guarantee the
    // failure is visible on stderr and the exit code is non-zero, which is what lets an
    // orchestrating agent stop waiting.
    nodeProcess.on("unhandledRejection", (reason: unknown) => {
      nodeProcess.stderr.write(
        `trailstep: fatal unhandled rejection: ${formatFatalError(reason)}\n`,
      );
      nodeProcess.exitCode = 1;
    });

    nodeProcess.on("uncaughtException", (error: Error) => {
      nodeProcess.stderr.write(`trailstep: fatal uncaught exception: ${formatFatalError(error)}\n`);
      nodeProcess.exit(1);
    });

    const abortController = new AbortController();
    let pendingSignal: NodeJS.Signals | undefined;
    let fallbackExit: ReturnType<typeof setTimeout> | undefined;
    const forceExitCode = (signal: NodeJS.Signals): number => (signal === "SIGINT" ? 130 : 143);
    const handleSignal = (signal: NodeJS.Signals): void => {
      if (pendingSignal !== undefined) {
        cleanup();
        nodeProcess.exit(forceExitCode(signal));
      }
      pendingSignal = signal;
      abortController.abort();
      // Give abort-aware commands (watch/ps --watch) time to emit a clean snapshot
      // and return normally; if a command ignores the signal, exit with the signal code.
      fallbackExit = setTimeout(() => {
        nodeProcess.exit(forceExitCode(signal));
      }, 5_000);
      fallbackExit.unref?.();
    };
    const onSigint = (): void => handleSignal("SIGINT");
    const onSigterm = (): void => handleSignal("SIGTERM");
    const cleanup = (): void => {
      nodeProcess.off("SIGINT", onSigint);
      nodeProcess.off("SIGTERM", onSigterm);
      if (fallbackExit !== undefined) {
        clearTimeout(fallbackExit);
        fallbackExit = undefined;
      }
    };
    nodeProcess.on("SIGINT", onSigint);
    nodeProcess.on("SIGTERM", onSigterm);

    void main({ signal: abortController.signal })
      .then((exitCode) => {
        cleanup();
        if (process) {
          process.exitCode = exitCode;
        }
      })
      .catch((error: unknown) => {
        cleanup();
        // `main()` handles expected operational errors itself; anything reaching here is a bug.
        nodeProcess.stderr.write(`trailstep: fatal error: ${formatFatalError(error)}\n`);
        nodeProcess.exitCode = 1;
      });
  }
}

function formatFatalError(error: unknown): string {
  const primary = error instanceof Error ? (error.stack ?? error.message) : String(error);
  const causes: string[] = [];
  let cause = error instanceof Error ? error.cause : undefined;
  const seen = new Set<unknown>();
  while (cause !== undefined && !seen.has(cause)) {
    seen.add(cause);
    causes.push(cause instanceof Error ? cause.message : String(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return [primary, ...causes.map((message) => `Caused by: ${message}`)].join("\n");
}
