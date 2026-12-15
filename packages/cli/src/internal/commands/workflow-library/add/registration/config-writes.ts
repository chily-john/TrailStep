import { join, resolve } from "node:path";

import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import {
  type ConfigScopeLocation,
  loadConfigScope,
  mutateConfigScope,
  writeConfigScopeErrors,
} from "../../../../project/config/config.js";
import {
  mergeRecommendedConfig,
  type RecommendedConfigPlan,
  readRecommendedConfigPlanFromPackageJsonFile,
} from "../../../../project/recommended-config/recommended-config.js";
import { projectScope } from "../../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import { isDirectWorkflowFileReference } from "../../../../workflows/reference/reference.js";

import type { PreparedAddSource } from "../source/source.js";

export async function applyRecommendedConfigForPreparedSource(
  preparedSource: Extract<PreparedAddSource, { readonly status: "ready" }>,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<void> {
  const plan = await buildRecommendedConfigPlanForPreparedSource(preparedSource, scope, context);
  if (plan === undefined) {
    return;
  }

  const location: ConfigScopeLocation = {
    projectRoot: (await projectScope(context)).projectRoot,
    homeDir: context.homeDir,
  };
  let merge: ReturnType<typeof mergeRecommendedConfig> | undefined;
  const result = await mutateConfigScope(scope, location, (config) => {
    merge = mergeRecommendedConfig(config, plan);
    return merge.config;
  });
  writeConfigScopeErrors(context.io, result.errors);
  if (merge === undefined) {
    return;
  }
  if (merge.addedAgents.length === 0 && merge.addedWorkflowRoles.length === 0) {
    context.io.writeLine(`Recommended config from ${plan.packageName}: nothing to add.`);
  } else {
    context.io.writeLine(
      `Applied recommended config from ${plan.packageName}: added ${merge.addedAgents.length} agent(s), ${merge.addedWorkflowRoles.length} workflow role mapping(s).`,
    );
  }
  for (const conflict of merge.conflicts) {
    context.io.writeError(`Recommended config conflict: ${conflict}`);
  }
}

export async function reportDryRunRecommendedConfigPlan(
  plan: RecommendedConfigPlan | undefined,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<void> {
  if (plan === undefined) {
    return;
  }

  const location: ConfigScopeLocation = {
    projectRoot: (await projectScope(context)).projectRoot,
    homeDir: context.homeDir,
  };
  const config = (await loadConfigScope(scope, location)).value ?? {};
  const merge = mergeRecommendedConfig(config, plan);
  context.io.writeLine(
    `Would apply recommended config from ${plan.packageName}: add ${merge.addedAgents.length} agent(s), ${merge.addedWorkflowRoles.length} workflow role mapping(s), ${merge.conflicts.length} conflict(s).`,
  );
  for (const conflict of merge.conflicts) {
    context.io.writeLine(`Would report recommended config conflict: ${conflict}`);
  }
}

export async function buildRecommendedConfigPlanForPreparedSource(
  preparedSource: Extract<PreparedAddSource, { readonly status: "ready" }>,
  _scope: WorkflowRegistryScope,
  _context: CliCommandContext,
): Promise<RecommendedConfigPlan | undefined> {
  const packageJsonPath = packageJsonPathForPreparedSource(preparedSource);
  if (packageJsonPath === undefined) {
    return undefined;
  }
  return readRecommendedConfigPlanFromPackageJsonFile(packageJsonPath, preparedSource.source);
}

function packageJsonPathForPreparedSource(
  preparedSource: Extract<PreparedAddSource, { readonly status: "ready" }>,
): string | undefined {
  if (preparedSource.installedPackage !== undefined) {
    return join(
      preparedSource.installedPackage.installRoot,
      "node_modules",
      ...preparedSource.installedPackage.packageName.split("/"),
      "package.json",
    );
  }
  if (isDirectWorkflowFileReference(preparedSource.source)) {
    // Local file and directory sources resolve relative to the source path.
    // Plain workflow files have no package.json there (ENOENT/ENOTDIR means no plan);
    // local directory packages resolve to their manifest.
    return resolve(preparedSource.cwd, preparedSource.source, "package.json");
  }
  return resolve(
    preparedSource.cwd,
    "node_modules",
    ...preparedSource.source.split("/"),
    "package.json",
  );
}
