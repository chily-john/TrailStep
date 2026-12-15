import type { ConfiguredCustomProvider } from "../../../../agents/config/config.js";
import {
  blockDeleteWhenAgentReferrersExist,
  readAgentEntryItems,
  renameAgentRefsInConfig,
} from "../../../../agents/config/config.js";
import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import {
  CONFIG_SCOPES_FOR_SCAN,
  type ConfigScopeLocation,
  configScopePath,
  loadConfigScope,
  mutateConfigScope,
  mutateConfigScopes,
  toMutableRecord,
  writeConfigScopeErrors,
} from "../../../../project/config/config.js";
import { projectScope } from "../../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import type {
  AgentDeleteParams,
  AgentEntryItems,
  AgentRenameParams,
  AgentSetParams,
  InteractiveWorkflowRoleRow,
} from "./agent-entry.types.js";

export const RESERVED_AGENT_NAMES = ["default", "tiny", "small", "medium", "large", "xl"] as const;

async function scopeLocation(context: CliCommandContext): Promise<ConfigScopeLocation> {
  const scope = await projectScope(context);
  return { projectRoot: scope.projectRoot, homeDir: context.homeDir };
}

/**
 * Validates a positional agent name. Lives with the entry capability because
 * both the argv parser and the interactive flows validate the same rule.
 */
export function assertAgentName(
  value: string | undefined,
  message: string,
): asserts value is string {
  if (value === undefined || value.trim().length === 0 || value.startsWith("--")) {
    throw new CliUsageError(message);
  }
}

export async function setAgent(args: AgentSetParams, context: CliCommandContext): Promise<number> {
  const location = await scopeLocation(context);
  const configPath = configScopePath(args.scope, location);
  const result = await mutateConfigScope(args.scope, location, (config) => {
    const agents = toMutableRecord(config.agents);
    agents[args.name] = [
      {
        provider: args.provider,
        ...(args.model === undefined ? {} : { model: args.model }),
        ...(args.thinking === undefined || args.thinking === "none"
          ? {}
          : { thinking: args.thinking }),
      },
    ];
    return { ...config, agents };
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Wrote agent ${args.name} to ${configPath}.`);
  return 0;
}

export async function deleteAgent(
  args: AgentDeleteParams,
  context: CliCommandContext,
): Promise<number> {
  const location = await scopeLocation(context);
  await blockDeleteWhenAgentReferrersExist(args.name, {
    projectRoot: location.projectRoot,
    homeDir: context.homeDir,
  });
  const configPath = configScopePath(args.scope, location);
  const result = await mutateConfigScope(args.scope, location, (config) => {
    const agents = toMutableRecord(config.agents);
    if (!Object.hasOwn(agents, args.name)) {
      throw new CliUsageError(`Agent ${args.name} does not exist in ${args.scope} config.`);
    }
    delete agents[args.name];
    return { ...config, agents };
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Deleted agent ${args.name} from ${configPath}.`);
  return 0;
}

export async function renameAgent(
  args: AgentRenameParams,
  context: CliCommandContext,
): Promise<number> {
  const location = await scopeLocation(context);
  // One transaction covers all three scopes: reference rewrites and the target
  // entry rename commit or roll back together (AS6-6).
  const result = await mutateConfigScopes({
    ...location,
    plans: CONFIG_SCOPES_FOR_SCAN.map((scope) => ({
      scope,
      // The target scope must be readable and writable; other scopes are only
      // rewritten best-effort and an unreadable one is already reported.
      allowUnreadable: scope !== args.scope,
      mutate: (config) => {
        const renamedRefs = renameAgentRefsInConfig(config, args.oldName, args.newName);
        if (scope !== args.scope) {
          return renamedRefs;
        }
        const agents = toMutableRecord(renamedRefs.agents);
        if (!Object.hasOwn(agents, args.oldName)) {
          throw new CliUsageError(`Agent ${args.oldName} does not exist in ${args.scope} config.`);
        }
        if (Object.hasOwn(agents, args.newName)) {
          throw new CliUsageError(`Agent ${args.newName} already exists in ${args.scope} config.`);
        }
        const renamedAgents = toMutableRecord(agents);
        const entry = renamedAgents[args.oldName];
        delete renamedAgents[args.oldName];
        renamedAgents[args.newName] = entry;
        return { ...renamedRefs, agents: renamedAgents };
      },
    })),
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Renamed agent ${args.oldName} to ${args.newName}.`);
  return 0;
}

export async function writeNamedAgent(
  scope: WorkflowRegistryScope,
  name: string,
  entry: AgentEntryItems,
  context: CliCommandContext,
  customProviders?: ConfiguredCustomProvider | readonly ConfiguredCustomProvider[],
): Promise<void> {
  const location = await scopeLocation(context);
  const configPath = configScopePath(scope, location);
  const result = await mutateConfigScope(scope, location, (config) => {
    const agents = toMutableRecord(config.agents);
    agents[name] = entry;
    return withConfiguredCustomProviders({ ...config, agents }, customProviders);
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Wrote agent ${name} to ${configPath}.`);
}

export async function writeWorkflowRole(
  scope: WorkflowRegistryScope,
  row: InteractiveWorkflowRoleRow,
  entry: AgentEntryItems,
  context: CliCommandContext,
  customProviders?: ConfiguredCustomProvider | readonly ConfiguredCustomProvider[],
): Promise<void> {
  const location = await scopeLocation(context);
  const configPath = configScopePath(scope, location);
  const result = await mutateConfigScope(scope, location, (config) => {
    const workflows = toMutableRecord(config.workflows);
    const workflowConfig = toMutableRecord(workflows[row.workflowId]);
    const workflowAgents = toMutableRecord(workflowConfig.agents);
    workflowAgents[row.roleName] = entry;
    workflows[row.workflowId] = { ...workflowConfig, agents: workflowAgents };
    return withConfiguredCustomProviders({ ...config, workflows }, customProviders);
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Wrote workflow ${row.workflowId} role ${row.roleName} to ${configPath}.`);
}

export function customProviderList(
  customProvider: ConfiguredCustomProvider | undefined,
): readonly ConfiguredCustomProvider[] {
  return customProvider === undefined ? [] : [customProvider];
}

function withConfiguredCustomProviders(
  config: Record<string, unknown>,
  customProvidersInput: ConfiguredCustomProvider | readonly ConfiguredCustomProvider[] | undefined,
): Record<string, unknown> {
  const providers: readonly ConfiguredCustomProvider[] =
    customProvidersInput === undefined
      ? []
      : Array.isArray(customProvidersInput)
        ? customProvidersInput
        : [customProvidersInput];
  if (providers.length === 0) {
    return config;
  }

  const customProviders = toMutableRecord(config.customProviders);
  for (const customProvider of providers) {
    customProviders[customProvider.name] = { ...customProvider.config };
  }
  return { ...config, customProviders };
}

export async function findNamedAgentScope(
  name: string,
  context: CliCommandContext,
): Promise<WorkflowRegistryScope> {
  const location = await scopeLocation(context);
  for (const scope of CONFIG_SCOPES_FOR_SCAN) {
    const config = (await loadConfigScope(scope, location)).value ?? {};
    if (Object.hasOwn(toMutableRecord(config.agents), name)) {
      return scope;
    }
  }
  throw new CliUsageError(`Agent ${name} does not exist in any config scope.`);
}

type ReservedAgentName = (typeof RESERVED_AGENT_NAMES)[number];

export async function listNamedAgentChoices(
  context: CliCommandContext,
): Promise<readonly string[]> {
  const configured = new Set<string>();
  const location = await scopeLocation(context);
  for (const scope of CONFIG_SCOPES_FOR_SCAN) {
    const config = (await loadConfigScope(scope, location)).value ?? {};
    for (const name of Object.keys(toMutableRecord(config.agents))) {
      configured.add(name);
    }
  }

  // A reserved size name is only a real choice when some scope actually configures it;
  // offering `tiny`/`xl` unconditionally led the picker into "does not exist in any config
  // scope". Reserved names that ARE configured still sort first so the built-ins stay familiar.
  const names = [...configured];
  return names.sort((left, right) => {
    const leftReserved = RESERVED_AGENT_NAMES.includes(left as ReservedAgentName);
    const rightReserved = RESERVED_AGENT_NAMES.includes(right as ReservedAgentName);
    if (leftReserved && rightReserved) {
      return (
        RESERVED_AGENT_NAMES.indexOf(left as ReservedAgentName) -
        RESERVED_AGENT_NAMES.indexOf(right as ReservedAgentName)
      );
    }
    if (leftReserved) return -1;
    if (rightReserved) return 1;
    return left.localeCompare(right);
  });
}

export async function readNamedAgentEntry(
  scope: WorkflowRegistryScope,
  name: string,
  context: CliCommandContext,
): Promise<AgentEntryItems> {
  const config = (await loadConfigScope(scope, await scopeLocation(context))).value ?? {};
  return readAgentEntryItems(toMutableRecord(config.agents)[name]);
}

export async function readWorkflowRoleEntry(
  scope: WorkflowRegistryScope,
  row: InteractiveWorkflowRoleRow,
  context: CliCommandContext,
): Promise<AgentEntryItems> {
  const config = (await loadConfigScope(scope, await scopeLocation(context))).value ?? {};
  const workflowConfig = toMutableRecord(toMutableRecord(config.workflows)[row.workflowId]);
  const workflowAgents = toMutableRecord(workflowConfig.agents);
  return readAgentEntryItems(workflowAgents[row.roleName]);
}
