import { join } from "node:path";

import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import type { UpdateScope } from "../../../../notices/updates/updates.js";
import {
  type ConfigScopeLocation,
  configScopePath,
  loadConfigScope,
  mutateConfigScopes,
  writeConfigScopeErrors,
} from "../../../../project/config/config.js";
import {
  mergeRecommendedConfig,
  type RecommendedConfigPlan,
  readRecommendedConfigPlanFromPackageJsonFile,
} from "../../../../project/recommended-config/recommended-config.js";
import { projectScope } from "../../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import { workflowPackageInstallRootForMetadata } from "../../../../workflows/packages/packages.js";
import {
  listRegisteredWorkflowEntries,
  type RegisteredWorkflowEntry,
} from "../../../../workflows/registry/registry.js";

export interface RecommendedConfigApplication {
  readonly packageName: string;
  readonly scope: WorkflowRegistryScope;
  readonly configPath: string;
  readonly addedAgents: readonly string[];
  readonly addedWorkflowRoles: readonly string[];
  readonly conflicts: readonly string[];
  readonly nextConfig: Record<string, unknown>;
  readonly recommendedPlan: RecommendedConfigPlan;
}

/**
 * Additively re-applies each registered workflow package's `trailstep.recommendedConfig`
 * (same merge semantics as `add`: missing agents and missing workflow role mappings only,
 * never overwriting existing values). Conflicts are surfaced as warnings; `doctor` remains
 * the drift detector for anything left behind.
 */
export async function planRecommendedConfigApplications(
  context: CliCommandContext,
  scope: UpdateScope,
): Promise<readonly RecommendedConfigApplication[]> {
  const applications: RecommendedConfigApplication[] = [];
  const seenPackages = new Set<string>();
  const configByPath = new Map<string, Record<string, unknown>>();
  const projectRoot = (await projectScope(context)).projectRoot;
  const location: ConfigScopeLocation = { projectRoot, homeDir: context.homeDir };
  const registryContext = { projectRoot, homeDir: context.homeDir };

  const entries = await listRegisteredWorkflowEntries(registryContext);
  const scopedEntries =
    scope.kind === "workflow" ? entriesForWorkflow(entries, scope.name) : entries;

  for (const entry of scopedEntries) {
    const metadata = entry.packageMetadata;
    if (metadata === undefined) {
      continue;
    }
    if (!scopeAllowsInstallScope(scope, metadata.installScope)) {
      continue;
    }
    const packageKey = `${metadata.installScope}:${metadata.packageName}`;
    if (seenPackages.has(packageKey)) {
      continue;
    }
    seenPackages.add(packageKey);

    const packageJsonPath = join(
      workflowPackageInstallRootForMetadata(metadata, registryContext),
      "node_modules",
      ...metadata.packageName.split("/"),
      "package.json",
    );
    const plan = await readRecommendedConfigPlanFromPackageJsonFile(
      packageJsonPath,
      metadata.packageName,
    );
    if (plan === undefined) {
      continue;
    }

    const configPath = configScopePath(metadata.installScope, location);
    let config = configByPath.get(configPath);
    if (config === undefined) {
      config = (await loadConfigScope(metadata.installScope, location)).value ?? {};
      configByPath.set(configPath, config);
    }
    const merge = mergeRecommendedConfig(config, plan);
    configByPath.set(configPath, merge.config);
    applications.push({
      packageName: plan.packageName,
      scope: metadata.installScope,
      configPath,
      addedAgents: merge.addedAgents,
      addedWorkflowRoles: merge.addedWorkflowRoles,
      conflicts: merge.conflicts,
      nextConfig: merge.config,
      recommendedPlan: plan,
    });
  }

  return applications;
}

function entriesForWorkflow(
  entries: readonly RegisteredWorkflowEntry[],
  workflowRef: string,
): readonly RegisteredWorkflowEntry[] {
  const fullRefMatches = entries.filter(
    (entry) => `${entry.namespace}/${entry.name}` === workflowRef,
  );
  if (fullRefMatches.length > 0) {
    return fullRefMatches;
  }
  return entries.filter((entry) => entry.name === workflowRef);
}

function scopeAllowsInstallScope(scope: UpdateScope, installScope: WorkflowRegistryScope): boolean {
  switch (scope.kind) {
    case "global":
      return installScope === "global";
    case "project":
      return installScope === "project" || installScope === "local";
    case "all":
    case "workflows":
    case "workflow":
      return true;
  }
}

/**
 * Second, split consent for recommended config additions riding along with other
 * update changes. The blanket confirmUpdate() covers the rest of the update.
 */
export async function confirmRecommendedConfigAdditions(
  confirm: (prompt: string) => Promise<boolean>,
  applications: readonly RecommendedConfigApplication[],
): Promise<boolean> {
  const withAdditions = applications.filter(
    (application) =>
      application.addedAgents.length > 0 || application.addedWorkflowRoles.length > 0,
  );
  const agentCount = withAdditions.reduce(
    (total, application) => total + application.addedAgents.length,
    0,
  );
  const workflowRoleCount = withAdditions.reduce(
    (total, application) => total + application.addedWorkflowRoles.length,
    0,
  );
  return confirm(
    `Apply recommended config additions from ${recommendedConfigPackagesWithAdditions(
      applications,
    ).join(", ")} (${agentCount} agent(s), ${workflowRoleCount} workflow role mapping(s))?`,
  );
}

export function recommendedConfigPackagesWithAdditions(
  applications: readonly RecommendedConfigApplication[],
): readonly string[] {
  return applications
    .filter(
      (application) =>
        application.addedAgents.length > 0 || application.addedWorkflowRoles.length > 0,
    )
    .map((application) => application.packageName);
}

/** Writes the planned recommended config additions to their config files. */
export async function applyRecommendedConfigApplications(
  applications: readonly RecommendedConfigApplication[],
  context: CliCommandContext,
): Promise<void> {
  const location: ConfigScopeLocation = {
    projectRoot: (await projectScope(context)).projectRoot,
    homeDir: context.homeDir,
  };
  const applicationsByScope = new Map<WorkflowRegistryScope, RecommendedConfigApplication[]>();
  for (const application of applications) {
    if (application.addedAgents.length === 0 && application.addedWorkflowRoles.length === 0) {
      continue;
    }
    const entries = applicationsByScope.get(application.scope) ?? [];
    entries.push(application);
    applicationsByScope.set(application.scope, entries);
  }
  if (applicationsByScope.size === 0) {
    return;
  }
  const result = await mutateConfigScopes({
    ...location,
    plans: [...applicationsByScope.entries()].map(([scope, scopeApplications]) => ({
      scope,
      mutate: (config) => {
        let nextConfig = config;
        for (const application of scopeApplications) {
          nextConfig = mergeRecommendedConfig(nextConfig, application.recommendedPlan).config;
        }
        return nextConfig;
      },
    })),
  });
  writeConfigScopeErrors(context.io, result.errors);
  for (const application of applications) {
    if (application.addedAgents.length === 0 && application.addedWorkflowRoles.length === 0) {
      continue;
    }
    context.io.writeLine(
      `Applied recommended config from ${application.packageName}: added ${application.addedAgents.length} agent(s), ${application.addedWorkflowRoles.length} workflow role mapping(s).`,
    );
  }
}
