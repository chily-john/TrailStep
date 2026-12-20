import type { TrailStepSettings } from "../../../../../contracts/agents/agents.types.js";
import { isRecord } from "../../../../../json/json.js";
import { parseSettings } from "../config-sections/config-sections.js";
import { parseAgentMappings } from "./mappings.js";
import type { RawTrailStepAgentMappings } from "./targets.js";

export interface RawTrailStepWorkflowConfig {
  readonly agents?: RawTrailStepAgentMappings;
  readonly settings?: TrailStepSettings;
}

export function parseWorkflows(
  value: unknown,
  diagnostics: string[],
): Record<string, RawTrailStepWorkflowConfig> | undefined {
  if (value === undefined) {
    return undefined;
  }

  const workflows: Record<string, RawTrailStepWorkflowConfig> = {};

  if (!isRecord(value)) {
    diagnostics.push("workflows must be an object when present.");
    return workflows;
  }

  for (const [workflowId, workflow] of Object.entries(value)) {
    if (!isRecord(workflow)) {
      diagnostics.push(`workflows.${workflowId} must be an object.`);
      continue;
    }

    const agents =
      workflow.agents === undefined
        ? undefined
        : parseAgentMappings(`workflows.${workflowId}.agents`, workflow.agents, diagnostics);

    const settings = parseSettings(
      `workflows.${workflowId}.settings`,
      workflow.settings,
      diagnostics,
    );

    workflows[workflowId] = {
      ...(agents === undefined ? {} : { agents }),
      ...(settings === undefined ? {} : { settings }),
    };
  }

  return workflows;
}
