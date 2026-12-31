import type {
  PackageCommandRunner,
  TrailStepCliIo,
  TrailStepCliPrompts,
} from "../../command-contract/command-contract.js";
import { toMutableRecord } from "../../project/config/config.js";
import {
  type ConfigureLiteralAgentTargetDefaults,
  configureLiteralAgentTarget,
} from "./configure-target-flow.js";
import { addAgentEntryItem, readAgentEntryItems } from "./entry-items-flow.js";

export interface AgentSetupWizardOptions {
  readonly config: Record<string, unknown>;
  readonly agentName: string;
  readonly prompts?: TrailStepCliPrompts;
  /** Headless target defaults; takes precedence over prompts when both are supplied. */
  readonly defaults?: ConfigureLiteralAgentTargetDefaults;
  readonly providerChoices: readonly string[];
  readonly cwd?: string;
  readonly io?: TrailStepCliIo;
  readonly packageCommandRunner?: PackageCommandRunner;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface AgentSetupWizardResult {
  readonly config: Record<string, unknown>;
  readonly providerSelection: string;
}

export async function runAgentSetupWizard(
  options: AgentSetupWizardOptions,
): Promise<AgentSetupWizardResult> {
  const commonOptions = {
    providerChoices: options.providerChoices,
    cwd: options.cwd,
    io: options.io,
    packageCommandRunner: options.packageCommandRunner,
    env: options.env,
  };
  const configured =
    options.defaults !== undefined
      ? await configureLiteralAgentTarget({ ...commonOptions, defaults: options.defaults })
      : await configureLiteralAgentTarget({ ...commonOptions, prompts: options.prompts });

  const agents = toMutableRecord(options.config.agents);
  const existingItems = readAgentEntryItems(agents[options.agentName]);
  agents[options.agentName] = addAgentEntryItem(existingItems, { ...configured.target });

  if (configured.customProvider === undefined) {
    return {
      config: { ...options.config, agents },
      providerSelection: configured.providerSelection,
    };
  }

  const customProviders = toMutableRecord(options.config.customProviders);
  customProviders[configured.customProvider.name] = { ...configured.customProvider.config };
  return {
    config: { ...options.config, customProviders, agents },
    providerSelection: configured.providerSelection,
  };
}

export function hasConfiguredAgentEntries(config: Record<string, unknown>): boolean {
  const agents = toMutableRecord(config.agents);
  return Object.values(agents).some((entry) => readAgentEntryItems(entry).length > 0);
}
