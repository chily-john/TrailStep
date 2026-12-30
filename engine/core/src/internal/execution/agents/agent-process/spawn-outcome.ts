// The spawn-outcome concept: the one module that turns a resolved argv into a
// `WorkingAgentProcessResult` and that owns the termination the outcome depends
// on (an aborted or timed-out attempt is dead before the next one starts).
//
// Placement (N-3, placement-doctrine amendment §1.1/§3.3): this is the agent
// process lifecycle family, which already owns tree termination and live-child
// tracking. The outcome *shape* stays at rank 0 (`contracts/process`) because
// `contracts/run-context` (rank 0) declares a runner of that shape — moving the
// declaration down here would force rank 0 to keep a private copy, which is the
// split N-3 reports. The primitive used to live under the custom-provider
// target, but it is the default runner for manifest-provider targets and the
// injected `WorkingAgentProcessRunner` implementation, not a custom-provider
// detail.
import { spawn } from "node:child_process";

import type { WorkingAgentProcessRunner } from "../../../../contracts/process/process.types.js";
import { terminateChildProcessTree, trackLiveChild } from "./child-process/child-process.js";

/** Termination entry points the spawn outcome owns: abort kills, timeout bounds. */
export { withBoundedSettlement } from "./child-process/child-process.js";

export const spawnWorkingAgentProcess: WorkingAgentProcessRunner = async ({
  command,
  args,
  cwd,
  stdio,
  signal,
  env,
  progress,
  stderrMode,
}) => {
  return await new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const capture = stdio === "pipe";
    const child = spawn(command, args, {
      cwd,
      ...(env === undefined ? {} : { env }),
      shell: false,
      // Stderr is always captured for failure artifacts while stdout keeps
      // the caller's requested behavior (live inherit vs. captured pipe).
      stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    progress?.markSpawned(child.pid);

    // Registered so a runner that dies (SIGKILL/OOM) does not leave an agent CLI writing
    // into an abandoned run directory; untracked on every settlement path below.
    const untrack = trackLiveChild(child);
    let termination: Promise<void> | undefined;

    const onAbort = (): void => {
      // Kick off termination once; the completion path awaits the same promise so the caller
      // never races a live child.
      termination ??= terminateChildProcessTree(child).catch(() => undefined);
    };
    if (signal?.aborted === true) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }

    if (child.stdout !== null) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        progress?.recordOutput(chunk.length);
      });
    }

    if (child.stderr !== null) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
        progress?.recordOutput(chunk.length);
        // Mirror captured stderr only in human-facing mode; the stream is
        // always retained for failure artifacts and rate-limit detection.
        if ((stderrMode ?? "mirror") === "mirror") {
          process.stderr.write(chunk);
        }
      });
    }

    child.on("error", (error) => {
      untrack();
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      void (async () => {
        untrack();
        progress?.markExited();
        signal?.removeEventListener("abort", onAbort);
        // `close` fires after the stdio streams drained, but an abort-triggered
        // termination may still be in flight: awaiting it here is what guarantees the
        // caller's next attempt starts with a dead predecessor.
        if (termination !== undefined) {
          await termination;
        }
        resolve({
          exitCode: code ?? 1,
          ...(capture ? { stdout } : {}),
          stderr,
        });
      })();
    });
  });
};
