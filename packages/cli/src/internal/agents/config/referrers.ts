import { isRecord } from "@trailstep/core";
import { CliUsageError } from "../../command-contract/command-contract.js";
import {
  CONFIG_SCOPES_FOR_SCAN,
  type ConfigScopeLocation,
  loadConfigScope,
  mutateConfigScopes,
} from "../../project/config/config.js";
import type {
  WorkflowRegistryContext,
  WorkflowRegistryScope,
} from "../../workflow-vocabulary/workflow-vocabulary.js";

function scopeLocation(context: WorkflowRegistryContext): ConfigScopeLocation {
  return { projectRoot: context.projectRoot, homeDir: context.homeDir };
}

export interface AgentReferrer {
  readonly scope: WorkflowRegistryScope;
  readonly path: string;
}

export async function findAgentReferrers(
  ref: string,
  context: WorkflowRegistryContext,
): Promise<readonly AgentReferrer[]> {
  const referrers: AgentReferrer[] = [];

  const location = scopeLocation(context);
  for (const scope of CONFIG_SCOPES_FOR_SCAN) {
    const config = (await loadConfigScope(scope, location)).value ?? {};
    collectAgentReferrers(config.agents, `agents`, ref, scope, referrers);
    collectWorkflowRoleReferrers(config.workflows, `workflows`, ref, scope, referrers);
  }

  return referrers;
}

export async function blockDeleteWhenAgentReferrersExist(
  ref: string,
  context: WorkflowRegistryContext,
): Promise<void> {
  const referrers = await findAgentReferrers(ref, context);
  if (referrers.length === 0) {
    return;
  }

  throw new CliUsageError(
    `Cannot delete agent ${ref} because it is referenced by ${referrers
      .map((referrer) => `${referrer.scope}: ${referrer.path}`)
      .join(", ")}.`,
  );
}

export async function renameAgentRefs(
  oldRef: string,
  newRef: string,
  context: WorkflowRegistryContext,
): Promise<void> {
  const location = scopeLocation(context);
  await mutateConfigScopes({
    ...location,
    plans: CONFIG_SCOPES_FOR_SCAN.map((scope) => ({
      scope,
      mutate: (config) => renameAgentRefsInConfig(config, oldRef, newRef),
    })),
  });
}

/**
 * Pure mutator shared by `renameAgentRefs` and `renameAgent`'s single
 * transaction. Only agent-entry arrays are rewritten: a literal `ref` key
 * anywhere else in the config is unrelated and must not change (AS6-6).
 */
export function renameAgentRefsInConfig(
  config: Record<string, unknown>,
  oldRef: string,
  newRef: string,
): Record<string, unknown> {
  let changed = false;
  const next: Record<string, unknown> = { ...config };

  if (isRecord(config.agents)) {
    const agents = renameAgentMapRefs(config.agents, oldRef, newRef);
    changed ||= agents.changed;
    next.agents = agents.value;
  }

  if (isRecord(config.workflows)) {
    const workflows: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [workflowName, workflowConfig] of Object.entries(config.workflows)) {
      if (!isRecord(workflowConfig)) {
        workflows[workflowName] = workflowConfig;
        continue;
      }
      const renamedWorkflow = renameWorkflowRefs(workflowConfig, oldRef, newRef);
      changed ||= renamedWorkflow.changed;
      workflows[workflowName] = renamedWorkflow.value;
    }
    next.workflows = workflows;
  }

  return changed ? next : config;
}

function renameWorkflowRefs(
  workflowConfig: Record<string, unknown>,
  oldRef: string,
  newRef: string,
): { readonly value: Record<string, unknown>; readonly changed: boolean } {
  let changed = false;
  const next: Record<string, unknown> = Object.assign(
    Object.create(null) as Record<string, unknown>,
    workflowConfig,
  );
  for (const [roleName, roleValue] of Object.entries(workflowConfig)) {
    if (roleName === "agents") {
      continue;
    }
    const renamed = renameEntryArrayRefs(roleValue, oldRef, newRef);
    changed ||= renamed.changed;
    next[roleName] = renamed.value;
  }
  if (isRecord(workflowConfig.agents)) {
    const renamedAgents = renameAgentMapRefs(workflowConfig.agents, oldRef, newRef);
    changed ||= renamedAgents.changed;
    next.agents = renamedAgents.value;
  }
  return { value: changed ? next : workflowConfig, changed };
}

function renameAgentMapRefs(
  agents: Record<string, unknown>,
  oldRef: string,
  newRef: string,
): { readonly value: Record<string, unknown>; readonly changed: boolean } {
  let changed = false;
  const next: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [agentName, entry] of Object.entries(agents)) {
    const renamed = renameEntryArrayRefs(entry, oldRef, newRef);
    changed ||= renamed.changed;
    next[agentName] = renamed.value;
  }
  return { value: changed ? next : agents, changed };
}

function renameEntryArrayRefs(
  value: unknown,
  oldRef: string,
  newRef: string,
): { readonly value: unknown; readonly changed: boolean } {
  if (!Array.isArray(value)) {
    return { value, changed: false };
  }
  let changed = false;
  const items = value.map((item) => {
    if (isRecord(item) && item.ref === oldRef) {
      changed = true;
      return { ...item, ref: newRef };
    }
    return item;
  });
  return { value: changed ? items : value, changed };
}

function collectAgentReferrers(
  value: unknown,
  path: string,
  ref: string,
  scope: WorkflowRegistryScope,
  referrers: AgentReferrer[],
): void {
  if (!isRecord(value)) {
    return;
  }

  for (const [agentName, entry] of Object.entries(value)) {
    collectAgentEntryReferrers(entry, `${path}.${agentName}`, ref, scope, referrers);
  }
}

function collectWorkflowRoleReferrers(
  value: unknown,
  path: string,
  ref: string,
  scope: WorkflowRegistryScope,
  referrers: AgentReferrer[],
): void {
  if (!isRecord(value)) {
    return;
  }

  for (const [workflowName, workflowConfig] of Object.entries(value)) {
    if (!isRecord(workflowConfig)) {
      continue;
    }
    for (const [roleName, roleConfig] of Object.entries(workflowConfig)) {
      collectAgentEntryReferrers(
        roleConfig,
        `${path}.${workflowName}.${roleName}`,
        ref,
        scope,
        referrers,
      );
    }
    collectAgentReferrers(
      workflowConfig.agents,
      `${path}.${workflowName}.agents`,
      ref,
      scope,
      referrers,
    );
  }
}

function collectAgentEntryReferrers(
  value: unknown,
  path: string,
  ref: string,
  scope: WorkflowRegistryScope,
  referrers: AgentReferrer[],
): void {
  if (!Array.isArray(value)) {
    return;
  }

  value.forEach((item, index) => {
    if (isRecord(item) && item.ref === ref) {
      referrers.push({ scope, path: `${path}[${index}]` });
    }
  });
}
