import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import {
  loadProviderPackage,
  migrateLegacyCustomProvidersConfig,
  resolveRegisteredProviderPackageRoot,
} from "../../../../packages/providers/providers.js";
import {
  CONFIG_SCOPES_FOR_SCAN,
  configScopePath,
  isRecord,
  loadConfigScope,
  mutateConfigScope,
  mutateConfigScopes,
  toMutableRecord,
  writeConfigScopeErrors,
} from "../../../../project/config/config.js";
import { projectScopeLocation } from "../../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import {
  discardProviderPackageInstallSnapshot,
  type ProviderReferrer,
  prepareProviderForAdd,
  readRegistration,
  reportProviderPackageInstallCleanup,
  type TrailStepProviderManifest,
  type TrailStepProviderRegistration,
} from "../package/package.js";

/**
 * Validates one `--scope` value for the providers command. Lives beside
 * `resolveScope` so the flag parser and the prompt path share one guard.
 */
export function parseScope(value: string): WorkflowRegistryScope {
  if (value === "local" || value === "project" || value === "global") {
    return value;
  }
  throw new CliUsageError(
    "trailstep providers requires --scope local, --scope project, or --scope global.",
  );
}

/**
 * Resolves the scope a provider operation runs against, prompting when the
 * command omitted `--scope`. Lives with the config/listing operations that use
 * it so the dispatch leaf never has to be imported back.
 */
export async function resolveScope(
  scope: WorkflowRegistryScope | undefined,
  context: CliCommandContext,
): Promise<WorkflowRegistryScope> {
  if (scope !== undefined) {
    return scope;
  }
  if (context.prompts === undefined) {
    throw new CliUsageError("trailstep providers requires --scope <local|project|global>.");
  }
  return parseScope(await context.prompts.select("Scope", ["local", "project", "global"]));
}

export async function addProvider(
  args: { readonly path: string; readonly scope?: WorkflowRegistryScope },
  context: CliCommandContext,
): Promise<number> {
  const scope = await resolveScope(args.scope, context);
  const prepared = await prepareProviderForAdd(args.path, scope, context);
  const location = await projectScopeLocation(context);
  const configPath = configScopePath(scope, location);
  const providerId = prepared.manifest.id;
  const installedPackageName =
    prepared.source.type === "local-manifest" || prepared.source.type === "legacy-custom-provider"
      ? prepared.manifest.id
      : prepared.source.packageName;
  let result: Awaited<ReturnType<typeof mutateConfigScope>>;
  try {
    result = await mutateConfigScope(scope, location, (config) => {
      const providers = toMutableRecord(config.providers);
      if (Object.hasOwn(providers, providerId)) {
        throw new CliUsageError(
          `Provider ${providerId} already exists in ${scope} config. Remove it first or choose a different provider id.`,
        );
      }
      if (Object.hasOwn(toMutableRecord(config.customProviders), providerId)) {
        throw new CliUsageError(
          `Provider ${providerId} conflicts with legacy customProviders.${providerId} in ${scope} config. Run trailstep providers migrate --scope ${scope} first.`,
        );
      }
      providers[providerId] = {
        source: prepared.source,
        manifest: prepared.manifest,
      } satisfies TrailStepProviderRegistration;
      return { ...config, providers };
    });
  } catch (error) {
    await reportProviderPackageInstallCleanup(
      prepared.installSnapshot,
      installedPackageName,
      scope,
      context,
    );
    throw error;
  }
  await discardProviderPackageInstallSnapshot(prepared.installSnapshot, context.io);
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Wrote provider ${providerId} to ${configPath}.`);
  writeProviderHookTrustWarning(context, prepared.hooksPresent);
  return 0;
}

export async function migrateProviders(
  args: { readonly scope?: WorkflowRegistryScope },
  context: CliCommandContext,
): Promise<number> {
  const scope = await resolveScope(args.scope, context);
  const location = await projectScopeLocation(context);
  let legacyProviderIds: readonly string[] = [];
  let diagnostics: readonly string[] = [];
  const preview = await loadConfigScope(scope, location);
  const hasPreservedRefusedEntries =
    preview.error === undefined &&
    preview.value !== undefined &&
    Object.keys(
      toMutableRecord(migrateLegacyCustomProvidersConfig(preview.value).config.customProviders),
    ).length > 0;
  const result = await mutateConfigScopes({
    ...location,
    plans: [
      {
        scope,
        mutate: (config) => {
          legacyProviderIds = Object.keys(toMutableRecord(config.customProviders)).sort();
          const migration = migrateLegacyCustomProvidersConfig(config);
          diagnostics = migration.diagnostics;
          return migration.config;
        },
      },
    ],
    // Preserved refused entries keep the pre-existing (already unparsable)
    // legacy shape, so core validation of the merged config would abort before
    // the valid entries can be migrated. The pre-state was invalid; preserving
    // the refused entries is the point of the migration.
    skipCoreValidation: hasPreservedRefusedEntries,
  });
  writeConfigScopeErrors(context.io, result.errors);

  for (const id of legacyProviderIds) {
    if (!diagnostics.some((diagnostic) => diagnostic.includes(`customProviders.${id}`))) {
      context.io.writeLine(`Migrated customProviders.${id} to providers.${id}`);
    }
  }
  for (const diagnostic of diagnostics) {
    context.io.writeError(diagnostic);
  }
  return 0;
}

export async function removeProvider(
  args: { readonly provider: string; readonly scope?: WorkflowRegistryScope },
  context: CliCommandContext,
): Promise<number> {
  const referrers = await findProviderReferrers(args.provider, context);
  if (referrers.length > 0) {
    throw new CliUsageError(
      `Cannot remove provider ${args.provider} because it is referenced by ${referrers
        .map((referrer) => `${referrer.scope}: ${referrer.path}`)
        .join(", ")}.`,
    );
  }

  const scope = await resolveScope(args.scope, context);
  const location = await projectScopeLocation(context);
  const configPath = configScopePath(scope, location);
  const result = await mutateConfigScope(scope, location, (config) => {
    const providers = toMutableRecord(config.providers);
    if (!Object.hasOwn(providers, args.provider)) {
      throw new CliUsageError(`Provider ${args.provider} does not exist in ${scope} config.`);
    }
    delete providers[args.provider];
    return { ...config, providers };
  });
  writeConfigScopeErrors(context.io, result.errors);
  context.io.writeLine(`Removed provider ${args.provider} from ${configPath}.`);
  return 0;
}

export function writeManifestDetails(
  manifest: TrailStepProviderManifest,
  context: CliCommandContext,
  hooksPresent = isRecord(manifest.hooks) && Object.keys(manifest.hooks).length > 0,
): void {
  context.io.writeLine(`Id: ${manifest.id}`);
  context.io.writeLine(`Display name: ${manifest.displayName}`);
  context.io.writeLine(`Working: ${manifest.working.supported ? "supported" : "unsupported"}`);
  context.io.writeLine(
    `Interactive: ${manifest.interactive.supported ? "supported" : "unsupported"}`,
  );
  context.io.writeLine(`Model override: ${manifest.model.supported ? "supported" : "unsupported"}`);
  context.io.writeLine(`Thinking: ${manifest.thinking.supported ? "supported" : "unsupported"}`);
  context.io.writeLine(`Hooks: ${hooksPresent ? "present" : "absent"}`);
  writeProviderHookTrustWarning(context, hooksPresent);
}

export function writeProviderHookTrustWarning(
  context: Pick<CliCommandContext, "io">,
  hooksPresent: boolean,
): void {
  if (!hooksPresent) {
    return;
  }
  context.io.writeLine("Warning: hook-backed provider actions executes provider package code.");
}

async function findProviderReferrers(
  provider: string,
  context: CliCommandContext,
): Promise<readonly ProviderReferrer[]> {
  const referrers: ProviderReferrer[] = [];
  const location = await projectScopeLocation(context);
  for (const scope of CONFIG_SCOPES_FOR_SCAN) {
    const config = (await loadConfigScope(scope, location)).value ?? {};
    collectProviderReferrers(config.agents, "agents", provider, scope, referrers);
    collectProviderReferrers(config.workflows, "workflows", provider, scope, referrers);
  }
  return referrers;
}

function collectProviderReferrers(
  value: unknown,
  path: string,
  provider: string,
  scope: WorkflowRegistryScope,
  referrers: ProviderReferrer[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectProviderReferrers(item, `${path}[${index}]`, provider, scope, referrers);
    });
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  if (value.provider === provider) {
    referrers.push({ scope, path: `${path}.provider` });
  }
  for (const [key, child] of Object.entries(value)) {
    collectProviderReferrers(child, `${path}.${key}`, provider, scope, referrers);
  }
}

export async function providerRegistrationHasHooks(
  value: unknown,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<boolean> {
  if (isRecord(value) && isRecord(value.manifest) && isRecord(value.manifest.hooks)) {
    return Object.keys(value.manifest.hooks).length > 0;
  }

  const registration = readRegistration(value);
  if (
    registration === undefined ||
    registration.source.type === "local-manifest" ||
    registration.source.type === "legacy-custom-provider" ||
    registration.source.packageName.length === 0
  ) {
    return false;
  }

  try {
    const packageRoot = await resolveRegisteredProviderPackageRoot(
      registration.source,
      scope,
      context,
    );
    return (await loadProviderPackage(packageRoot)).hooksPresent;
  } catch {
    return false;
  }
}
