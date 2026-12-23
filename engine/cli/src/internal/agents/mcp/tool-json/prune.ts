/**
 * Legacy generated per-workflow MCP tool JSON cleanup.
 *
 * The shared ownership parser and prune routine live in `@trailstep/core`; this
 * CLI module delegates so `trailstep mcp` startup cleanup and core storage
 * sweeps use the same single implementation.
 */
import type {
  PruneGeneratedMcpToolJsonOptions,
  PruneGeneratedMcpToolJsonResult,
} from "@trailstep/core";
import {
  pruneGeneratedMcpToolJsons as pruneGeneratedMcpToolJsonsInCore,
  pruneGeneratedMcpToolJsonsOnStartup as pruneGeneratedMcpToolJsonsOnStartupInCore,
} from "@trailstep/core";

export async function pruneGeneratedMcpToolJsons(
  options: PruneGeneratedMcpToolJsonOptions = {},
): Promise<PruneGeneratedMcpToolJsonResult> {
  return pruneGeneratedMcpToolJsonsInCore(options);
}

export async function pruneGeneratedMcpToolJsonsOnStartup(options: {
  readonly cwd: string;
  readonly writeStderr?: (message: string) => void;
}): Promise<void> {
  return pruneGeneratedMcpToolJsonsOnStartupInCore(options);
}
