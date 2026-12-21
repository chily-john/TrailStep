import type { TrailStepMcpConfig } from "../../../../../contracts/agents/agents.types.js";
import { isRecord } from "../../../../../json/json.js";

/**
 * Parses the optional `mcp` config section.
 *
 * The retired `perWorkflowTools` mode flag is tolerated and ignored (it has no
 * tool-mode effect, and malformed legacy values never fail config loading).
 * The section is returned absent when empty so unrelated callers see no
 * section for an all-legacy config.
 */
export function parseMcpConfig(
  path: string,
  value: unknown,
  diagnostics: string[],
): TrailStepMcpConfig | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object when present.`);
    return undefined;
  }

  const config: Record<string, unknown> = { ...value };
  delete config.perWorkflowTools;

  return Object.keys(config).length === 0 ? undefined : (config as TrailStepMcpConfig);
}
