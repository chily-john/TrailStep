import {
  checkRegisteredWorkflowMcpTools,
  refreshRegisteredWorkflowMcpTools,
} from "../../../../agents/mcp/registration/registration.js";
import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { projectScope } from "../../../../project/scope/scope.js";

/** Rewrites per-workflow MCP tool JSON for every registered workflow. */
export async function refreshRegisteredWorkflowMcpToolsAndReport(
  context: CliCommandContext,
): Promise<void> {
  const result = await refreshRegisteredWorkflowMcpTools({
    cwd: (await projectScope(context)).projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  for (const failure of result.failures) {
    context.io.writeError(
      `Warning: could not refresh MCP tool JSON for ${failure.registeredRef}: ${failure.message}`,
    );
  }
  if (result.generated.length > 0) {
    context.io.writeLine(
      `Refreshed MCP tool JSON for ${result.generated.length} registered workflow(s).`,
    );
  }
  if (result.pruned.length > 0) {
    context.io.writeLine(
      `Pruned ${result.pruned.length} orphaned TrailStep MCP tool JSON file(s).`,
    );
  }
}

/**
 * Reports stale/orphaned generated MCP tool JSON without writing anything and
 * returns the command exit code (0 fresh, 1 stale or orphaned).
 */
export async function checkRegisteredWorkflowMcpToolsAndReport(
  context: CliCommandContext,
): Promise<number> {
  const result = await checkRegisteredWorkflowMcpTools({
    cwd: (await projectScope(context)).projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  for (const entry of result.stale) {
    context.io.writeError(
      `Stale MCP tool JSON (${entry.reason}) for ${entry.registeredRef}: ${entry.filePath}`,
    );
  }
  for (const filePath of result.orphans) {
    context.io.writeError(`Orphan MCP tool JSON (no registered workflow matches): ${filePath}`);
  }
  if (result.ok) {
    context.io.writeLine("MCP tool JSON is fresh.");
    return 0;
  }
  context.io.writeError(
    `MCP tool JSON check failed: ${result.stale.length} stale, ${result.orphans.length} orphaned.`,
  );
  return 1;
}
