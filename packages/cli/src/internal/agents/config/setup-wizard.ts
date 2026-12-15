import { isRecord } from "@trailstep/core";
import type {
  PackageCommandRunner,
  TrailStepCliIo,
  TrailStepCliPrompts,
} from "../../command-contract/command-contract.js";
import { configureLiteralAgentTarget } from "./configure-target-flow.js";
import { addAgentEntryItem, readAgentEntryItems } from "./entry-items-flow.js";

export interface AgentSetupWizardOptions {
  readonly config: Record<string, unknown>;
  readonly agentName: string;
  readonly prompts: TrailStepCliPrompts;
  readonly providerChoices: readonly string[];
  readonly cwd?: string;
  readonly io?: TrailStepCliIo;
  readonly packageCommandRunner?: PackageCommandRunner;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export async function runAgentSetupWizard(
  options: AgentSetupWizardOptions,
): Promise<Record<string, unknown>> {
  const configured = await configureLiteralAgentTarget({
    prompts: options.prompts,
    providerChoices: options.providerChoices,
    cwd: options.cwd,
    io: options.io,
    packageCommandRunner: options.packageCommandRunner,
    env: options.env,
  });

  const agents = toMutableRecord(options.config.agents);
  const existingItems = readAgentEntryItems(agents[options.agentName]);
  agents[options.agentName] = addAgentEntryItem(existingItems, { ...configured.target });

  if (configured.customProvider === undefined) {
    return { ...options.config, agents };
  }

  const customProviders = toMutableRecord(options.config.customProviders);
  customProviders[configured.customProvider.name] = { ...configured.customProvider.config };
  return { ...options.config, customProviders, agents };
}

export function hasConfiguredAgentEntries(config: Record<string, unknown>): boolean {
  const agents = toMutableRecord(config.agents);
  return Object.values(agents).some((entry) => readAgentEntryItems(entry).length > 0);
}

function toMutableRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    return Object.create(null) as Record<string, unknown>;
  }
  return Object.assign(Object.create(null) as Record<string, unknown>, value);
}
