import {
  parseTrailStepConfig,
  parseWorkflowRegistryConfig,
  type TrailStepConfig,
} from "@trailstep/core";
import { scopeHomeDir } from "../scope/scope.js";
import { resolveProviderEvidenceRootsInScope } from "./provider-evidence-settings.js";
import {
  CliConfigError,
  type ConfigScopeError,
  type ConfigScopeLocation,
  collectConfigScopeErrors,
  configScopeDirectory,
  formatConfigValidationDetail,
  loadConfigScopes,
  mergeConfigScopes,
  toCoreTrailStepConfigValue,
} from "./scopes.js";

// The project config door also owns the record-shaped helpers the command flows
// share. `records.ts` defines them; this re-export keeps one import path for
// config consumers.
export { hasErrorCode, isNodeError, isRecord, toMutableRecord } from "./records.js";
export {
  CliConfigError,
  CONFIG_SCOPES_FOR_SCAN,
  type ConfigScope,
  type ConfigScopeError,
  type ConfigScopeLocation,
  configScopePath,
  loadConfigScope,
  mergeConfigScopes,
  writeConfigScopeErrors,
} from "./scopes.js";
export type {
  ConfigScopePlan,
  ConfigTransactionResult,
  ConfigTransactionValidationContext,
  ConfigTransactionValidator,
  MutateConfigScopesOptions,
} from "./transaction.js";
export { mutateConfigScope, mutateConfigScopes } from "./transaction.js";

type WorkflowRegistryConfig = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface TrailStepProjectConfig {
  readonly trailstepConfig: TrailStepConfig | undefined;
  readonly workflowRegistry: WorkflowRegistryConfig;
  /** Registry declared in `~/.trailstep/config.json` only, never merged with project scopes. */
  readonly globalWorkflowRegistry: WorkflowRegistryConfig;
  /** Config files that could not be read or parsed. Empty when everything loaded. */
  readonly configErrors: readonly ConfigScopeError[];
}

/**
 * Loads optional project configuration for workflow runs.
 *
 * A missing `.trailstep/config.json` is allowed so code-only workflows and commands that do not
 * need agent configuration can still run; core reports a workflow failure if a later agent step
 * requires configuration that was not provided.
 */
export async function loadTrailStepConfig(
  projectRoot = process.cwd(),
  options: LoadTrailStepProjectConfigOptions = {},
): Promise<TrailStepConfig | undefined> {
  return (await loadTrailStepProjectConfig(projectRoot, options)).trailstepConfig;
}

export interface LoadTrailStepProjectConfigOptions {
  readonly homeDir?: string;
}

export async function loadTrailStepProjectConfig(
  projectRoot = process.cwd(),
  options: LoadTrailStepProjectConfigOptions = {},
): Promise<TrailStepProjectConfig> {
  const homeDir = scopeHomeDir(options);
  const location: ConfigScopeLocation = { projectRoot, homeDir };
  const loaded = await loadConfigScopes(location);
  const configErrors = collectConfigScopeErrors(loaded);
  const user = loaded.global.value;
  const project = loaded.project.value;
  const projectLocal = loaded.local.value;

  // Resolve evidence roots per scope before merging, because merging drops
  // which config file declared a relative root.
  const resolvedUser = resolveProviderEvidenceRootsInScope(
    user,
    configScopeDirectory("global", location),
  );
  const resolvedProject = resolveProviderEvidenceRootsInScope(
    project,
    configScopeDirectory("project", location),
  );
  const resolvedProjectLocal = resolveProviderEvidenceRootsInScope(
    projectLocal,
    configScopeDirectory("local", location),
  );

  if (user === undefined && project === undefined && projectLocal === undefined) {
    return {
      trailstepConfig: undefined,
      workflowRegistry: {},
      globalWorkflowRegistry: {},
      configErrors,
    };
  }

  const mergedRunConfig = mergeConfigScopes([resolvedUser, resolvedProject, resolvedProjectLocal]);
  const mergedProjectRegistryConfig = mergeConfigScopes([resolvedProject, resolvedProjectLocal]);

  try {
    return {
      trailstepConfig: parseTrailStepConfig(toCoreTrailStepConfigValue(mergedRunConfig)),
      workflowRegistry: parseWorkflowRegistry(mergedProjectRegistryConfig),
      globalWorkflowRegistry: parseWorkflowRegistry(resolvedUser),
      configErrors,
    };
  } catch (error) {
    const detail = formatConfigValidationDetail(error);
    throw new CliConfigError(`Invalid .trailstep/config.json.${detail}`, { cause: error });
  }
}

/**
 * Parses a registry out of one scope config through the core-owned contract.
 * `workflows` is the only persisted registry key (D4); the former
 * `workflowRegistry` fallback was removed so writers and readers agree on one
 * key. A config that only carries `workflowRegistry` contributes no registry
 * entries.
 */
function parseWorkflowRegistry(value: unknown): WorkflowRegistryConfig {
  return parseWorkflowRegistryConfig([value]);
}
