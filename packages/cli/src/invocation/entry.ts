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
        `trailstep: fatal unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}\n`,
      );
      nodeProcess.exitCode = 1;
    });

    nodeProcess.on("uncaughtException", (error: Error) => {
      nodeProcess.stderr.write(
        `trailstep: fatal uncaught exception: ${error.stack ?? error.message}\n`,
      );
      nodeProcess.exit(1);
    });

    void main()
      .then((exitCode) => {
        if (process) {
          process.exitCode = exitCode;
        }
      })
      .catch((error: unknown) => {
        // `main()` handles CliUsageError/CliConfigError itself; anything reaching here is a bug.
        const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
        nodeProcess.stderr.write(`trailstep: fatal error: ${message}\n`);
        nodeProcess.exitCode = 1;
      });
  }
}
