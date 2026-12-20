import type { AgentProgressTracker } from "../../../../../contracts/process/process.types.js";

/**
 * Shared, mutable liveness probe for one in-flight agent attempt.
 *
 * The heartbeat reads it on an interval; the spawn primitive writes to it as the child
 * starts and as output arrives. It exists so `step.progress` can report what is actually
 * happening instead of a self-incremented counter that looks healthy while a provider CLI is
 * wedged. The tracker *shape* is a rank-0 process contract; this module owns the factory.
 */
export function createAgentProgressTracker(
  options: { readonly startedAt?: number; readonly now?: () => number } = {},
): AgentProgressTracker {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  let pid: number | undefined;
  let outputBytes = 0;
  let lastOutputAt = startedAt;
  let exited = false;

  return {
    markSpawned(nextPid) {
      if (nextPid !== undefined && Number.isInteger(nextPid)) {
        pid = nextPid;
      }
    },
    recordOutput(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) {
        return;
      }
      outputBytes += bytes;
      lastOutputAt = now();
    },
    markExited() {
      exited = true;
    },
    snapshot(at) {
      const current = at ?? now();
      return {
        elapsedMs: Math.max(0, current - startedAt),
        outputBytes,
        msSinceLastOutput: Math.max(0, current - lastOutputAt),
        exited,
        ...(pid === undefined ? {} : { pid }),
      };
    },
    isStalled(stallTimeoutMs, at) {
      if (exited || !Number.isFinite(stallTimeoutMs) || stallTimeoutMs <= 0) {
        return false;
      }
      const current = at ?? now();
      return current - lastOutputAt >= stallTimeoutMs;
    },
  };
}
