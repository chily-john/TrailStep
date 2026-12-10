import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import { migrateLegacyCustomProvidersConfig } from "../../../../packages/providers/provider-config-migration.js";
import { loadProviderPackage } from "../../../../packages/providers/provider-package-loader.js";
import { resolveRegisteredProviderPackageRoot } from "../../../../packages/providers/provider-package-root.js";
import { isRecord, toMutableRecord } from "../../../../project/config/config.js";
import {
  configPathForScope,
  readRawTrailStepConfigFile,
  type WorkflowRegistryScope,
  writeRawTrailStepConfigFile,
} from "../../../../workflows/registry/registry.js";
import {
  type ProviderManifestWithStoredMetadata,
  type ProviderReferrer,
  prepareProviderForAdd,
  readRegistration,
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
  const configPath = configPathForScope(scope, context);
  const config = await readRawTrailStepConfigFile(configPath);
  const providers = toMutableRecord(config.providers);
  providers[prepared.manifest.id] = {
    source: prepared.source,
    manifest: prepared.manifest,
  } satisfies TrailStepProviderRegistration;
  await writeRawTrailStepConfigFile(configPath, { ...config, providers });
  context.io.writeLine(`Wrote provider ${prepared.manifest.id} to ${configPath}.`);
  writeProviderHookTrustWarning(context, prepared.hooksPresent);
  return 0;
}

export async function migrateProviders(
  args: { readonly scope?: WorkflowRegistryScope },
  context: CliCommandContext,
): Promise<number> {
  const scope = await resolveScope(args.scope, context);
  const configPath = configPathForScope(scope, context);
  const config = await readRawTrailStepConfigFile(configPath);
  const legacyProviders = toMutableRecord(config.customProviders);
  const { config: migrated, diagnostics } = migrateLegacyCustomProvidersConfig(config);
  await writeRawTrailStepConfigFile(configPath, migrated);

  for (const id of Object.keys(legacyProviders).sort()) {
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
  const configPath = configPathForScope(scope, context);
  const config = await readRawTrailStepConfigFile(configPath);
  const providers = toMutableRecord(config.providers);
  if (!(args.provider in providers)) {
    throw new CliUsageError(`Provider ${args.provider} does not exist in ${scope} config.`);
  }
  delete providers[args.provider];
  await writeRawTrailStepConfigFile(configPath, { ...config, providers });
  context.io.writeLine(`Removed provider ${args.provider} from ${configPath}.`);
  return 0;
}

export function writeManifestDetails(
  manifest: ProviderManifestWithStoredMetadata,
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
  for (const scope of ["local", "project", "global"] as const) {
    const config = await readRawTrailStepConfigFile(configPathForScope(scope, context));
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
    const packageRoot = resolveRegisteredProviderPackageRoot(registration.source, scope, context);
    return (await loadProviderPackage(packageRoot)).hooksPresent;
  } catch {
    return false;
  }
}
