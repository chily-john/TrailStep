import { DEFAULT_STORAGE_LIFECYCLE_CONFIG } from "@trailstep/core";
import {
  type ConfigureLiteralAgentTargetDefaults,
  runAgentSetupWizard,
} from "../../../agents/config/config.js";
import { offerMcpRegistration } from "../../../agents/mcp/registration/registration.js";
import {
  createPackagedTrailStepSkillInstallationMarkers,
  hasCurrentTrailStepSkillInstallationMarkers,
  installPackagedTrailStepSkills,
  NO_SUPPORTED_SKILL_AGENTS_WARNING,
  type PackagedTrailStepSkillName,
  resolveTrailStepSkillAgentTargets,
  setTrailStepSkillInstallationMarkers,
  type TrailStepSkillInstallationMarker,
} from "../../../agents/trailstep-skill/trailstep-skill.js";
import {
  type CliCommand,
  type CliCommandContext,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  parseCommandFlags,
  type TrailStepCliPrompts,
} from "../../../command-contract/command-contract.js";
import {
  createPackageInstallSnapshot,
  discardPackageInstallSnapshot,
  installedPackageDirectoryPath,
  installPackage,
  PackageInstallError,
  type PackageInstallSnapshot,
  packageInstallRootForScope,
  reportPackageInstallRollback,
} from "../../../packages/installer/installer.js";
import {
  isOfficialProviderPackageName,
  loadProviderPackage,
  OFFICIAL_PROVIDER_PACKAGES,
} from "../../../packages/providers/providers.js";
import {
  configScopePath,
  isRecord,
  loadConfigScope,
  mutateConfigScope,
  toMutableRecord,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { promptSelect, promptText } from "../../../project/prompts/prompts.js";
import {
  DEFAULT_HEADLESS_SCOPE,
  GLOBAL_REGISTRY_SCOPES,
  parseOptionalTrailStepScope,
  projectScopeLocation,
  SCOPE_CHOICES,
  SCOPES_FOR_SCAN,
  trailStepSkillInstallTargetForScope,
} from "../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../workflow-vocabulary/workflow-vocabulary.js";

type SkillInstallMode = "prompt" | "install" | "skip";

interface InitCommandArgs {
  readonly scope?: WorkflowRegistryScope;
  readonly skillInstallMode: SkillInstallMode;
  readonly yes: boolean;
}

const SCOPE_PROMPT_LABEL = "Where should agent config be written?";
const SKILL_INSTALL_PROMPT_LABEL = "Install the TrailStep usage and authoring skills?";
const OFFICIAL_PROVIDER_ADD_GUIDANCE =
  "Don't see your provider? Add any TrailStep-compatible provider manifest/package with trailstep providers add <path-or-package>.";
const PROVIDER_CHOICES = OFFICIAL_PROVIDER_PACKAGES.map((provider) => provider.packageName).sort();
const HEADLESS_INIT_AGENT_DEFAULTS: ConfigureLiteralAgentTargetDefaults = {
  providerSelection: "@trailstep/provider-claude",
};
const HEADLESS_INIT_PROVIDER_REQUIRES_YES =
  "trailstep init requires --yes when prompts are unavailable. Use --yes for non-interactive setup.";

export const initCommand: CliCommand<InitCommandArgs> = {
  name: "init",
  parseArgs(argv: readonly string[]): InitCommandArgs {
    if (argv[0] !== "init") {
      throw new CliUsageError("Expected init command.");
    }

    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep init",
      booleanFlags: COMMAND_FLAG_SPECS.init.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.init.valueFlags,
    });
    const scope = parseOptionalTrailStepScope(flags.scope, {
      commandLabel: "trailstep init",
    });

    return {
      ...(scope === undefined ? {} : { scope }),
      skillInstallMode: resolveSkillInstallMode(flags),
      yes: flags.yes === "true",
    };
  },
  async run(args: InitCommandArgs, context: CliCommandContext): Promise<number> {
    if (!args.yes && context.prompts === undefined) {
      throw new CliUsageError(HEADLESS_INIT_PROVIDER_REQUIRES_YES);
    }

    const scope =
      args.scope ??
      (args.yes
        ? DEFAULT_HEADLESS_SCOPE
        : await promptSelect(
            SCOPE_PROMPT_LABEL,
            SCOPE_CHOICES,
            context.prompts,
            "trailstep init requires --scope <local|project|global> when prompts are unavailable.",
          ));
    const skillInstallMode: SkillInstallMode =
      args.yes && args.skillInstallMode === "prompt" ? "skip" : args.skillInstallMode;
    const agentSelection: InitAgentSelection = args.yes
      ? { defaults: HEADLESS_INIT_AGENT_DEFAULTS }
      : { prompts: requireInitPrompts(context) };

    const location = await projectScopeLocation(context);
    const projectRoot = location.projectRoot;
    const configPath = configScopePath(scope, location);
    const config = (await loadConfigScope(scope, location)).value ?? {};
    context.io.writeLine(OFFICIAL_PROVIDER_ADD_GUIDANCE);
    const installedProviderSnapshots: InstalledProviderSnapshot[] = [];
    let configResult: Awaited<ReturnType<typeof mutateConfigScope>>;
    try {
      let nextConfig = await runAgentSetupWithOfficialProviderRegistration({
        config,
        agentName: "default",
        scope,
        context,
        installedProviderSnapshots,
        agentSelection,
      });

      while (!args.yes && (await shouldConfigureAnotherAgent(context))) {
        const name = await promptText(
          "Agent name",
          undefined,
          context.prompts,
          "trailstep init requires an agent name.",
        );
        nextConfig = await runAgentSetupWithOfficialProviderRegistration({
          config: nextConfig,
          agentName: name,
          scope,
          context,
          installedProviderSnapshots,
          agentSelection,
        });
      }

      nextConfig = withStorageLifecycleDefaults(nextConfig);
      configResult = await mutateConfigScope(scope, location, () => nextConfig);
    } catch (error) {
      for (const entry of [...installedProviderSnapshots].reverse()) {
        await reportPackageInstallRollback(entry.snapshot, entry.packageName, scope, context.io);
      }
      throw error;
    }
    for (const entry of installedProviderSnapshots) {
      await discardPackageInstallSnapshot(entry.snapshot, context.io);
    }
    writeConfigScopeErrors(context.io, configResult.errors);
    context.io.writeLine(`Wrote TrailStep agent config to ${configPath}.`);

    if (skillInstallMode !== "skip") {
      const skillMarkers = await createPackagedTrailStepSkillInstallationMarkers(
        trailStepSkillInstallTargetForScope(scope),
      );
      if (await hasTrackedTrailStepSkillInstallation(scope, context, skillMarkers)) {
        context.io.writeLine("TrailStep usage and authoring skills are already installed.");
      } else if (await shouldInstallSkill(skillInstallMode, context)) {
        const skillAgentTargets = await resolveTrailStepSkillAgentTargets(scope, context);
        if (skillAgentTargets.length === 0) {
          context.io.writeError(NO_SUPPORTED_SKILL_AGENTS_WARNING);
        } else {
          const installed = await installTrailStepSkillOrThrow(scope, context, skillAgentTargets);
          if (installed) {
            await markTrailStepSkillInstalled(scope, context, skillMarkers);
            context.io.writeLine("Installed TrailStep usage and authoring skills.");
          }
        }
      }
    }

    await offerMcpRegistration({
      projectDir: projectRoot,
      io: context.io,
      assumeYes: args.yes,
      scope,
      ...(context.prompts === undefined ? {} : { prompts: context.prompts }),
      ...(context.env === undefined ? {} : { env: context.env }),
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
    });

    return 0;
  },
};

function resolveSkillInstallMode(flags: Record<string, string | undefined>): SkillInstallMode {
  const installSkill = flags["install-skill"] === "true";
  const noInstallSkill = flags["no-install-skill"] === "true";
  if (installSkill && noInstallSkill) {
    throw new CliUsageError("Use only one of --install-skill or --no-install-skill.");
  }
  if (installSkill) {
    return "install";
  }
  if (noInstallSkill) {
    return "skip";
  }
  return "prompt";
}

function stripLegacyCompressAfter(record: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(record, "compressAfter")) {
    return record;
  }
  const next = { ...record };
  delete next.compressAfter;
  return next;
}

function stripLegacyWorkflowCompressAfter(value: unknown): unknown {
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([workflowId, entry]) => [
      workflowId,
      isRecord(entry) ? stripLegacyCompressAfter(entry) : entry,
    ]),
  );
}

function withStorageLifecycleDefaults(config: Record<string, unknown>): Record<string, unknown> {
  const storage = toMutableRecord(config.storage);
  const lifecycle = stripLegacyCompressAfter(toMutableRecord(storage.lifecycle));
  const tmp = stripLegacyCompressAfter(toMutableRecord(lifecycle.tmp));
  const workflows = stripLegacyWorkflowCompressAfter(lifecycle.workflows);
  const defaults = DEFAULT_STORAGE_LIFECYCLE_CONFIG;
  const defaultTmp = defaults.tmp ?? {};
  storage.lifecycle = {
    ...lifecycle,
    enabled: lifecycle.enabled ?? defaults.enabled,
    archiveAfter: lifecycle.archiveAfter ?? defaults.archiveAfter,
    deleteAfter: lifecycle.deleteAfter ?? defaults.deleteAfter,
    tmp: {
      ...tmp,
      archiveAfter: tmp.archiveAfter ?? defaultTmp.archiveAfter,
      deleteAfter: tmp.deleteAfter ?? defaultTmp.deleteAfter,
    },
    ...(workflows === undefined ? {} : { workflows }),
    runOn: lifecycle.runOn ?? defaults.runOn,
    throttle: lifecycle.throttle ?? defaults.throttle,
  };
  return { ...config, storage };
}

async function shouldInstallSkill(
  mode: SkillInstallMode,
  context: CliCommandContext,
): Promise<boolean> {
  if (mode === "install") {
    return true;
  }
  if (mode === "skip" || context.prompts === undefined) {
    return false;
  }
  if (context.prompts.confirm !== undefined) {
    return context.prompts.confirm(SKILL_INSTALL_PROMPT_LABEL);
  }
  return (
    (await promptSelect(
      SKILL_INSTALL_PROMPT_LABEL,
      ["no", "yes"] as const,
      context.prompts,
      "trailstep init requires a yes/no answer.",
    )) === "yes"
  );
}

async function hasTrackedTrailStepSkillInstallation(
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
  expectedMarkers: Record<PackagedTrailStepSkillName, TrailStepSkillInstallationMarker>,
): Promise<boolean> {
  const location = await projectScopeLocation(context);
  for (const configScope of skillInstallationMarkerScopesForScope(scope)) {
    const config = (await loadConfigScope(configScope, location)).value ?? {};
    const markersForConfigScope = retargetSkillMarkers(
      expectedMarkers,
      trailStepSkillInstallTargetForScope(configScope),
    );
    if (hasCurrentTrailStepSkillInstallationMarkers(config, markersForConfigScope)) {
      return true;
    }
  }

  return false;
}

function skillInstallationMarkerScopesForScope(
  scope: WorkflowRegistryScope,
): readonly WorkflowRegistryScope[] {
  return scope === "global" ? GLOBAL_REGISTRY_SCOPES : SCOPES_FOR_SCAN;
}

async function markTrailStepSkillInstalled(
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
  markers: Record<PackagedTrailStepSkillName, TrailStepSkillInstallationMarker>,
): Promise<void> {
  const location = await projectScopeLocation(context);
  const result = await mutateConfigScope(scope, location, (config) =>
    setTrailStepSkillInstallationMarkers(config, markers),
  );
  writeConfigScopeErrors(context.io, result.errors);
}

function retargetSkillMarkers(
  markers: Record<PackagedTrailStepSkillName, TrailStepSkillInstallationMarker>,
  target: TrailStepSkillInstallationMarker["target"],
): Record<PackagedTrailStepSkillName, TrailStepSkillInstallationMarker> {
  return Object.fromEntries(
    Object.entries(markers).map(([name, marker]) => [name, { ...marker, target }]),
  ) as Record<PackagedTrailStepSkillName, TrailStepSkillInstallationMarker>;
}

async function installTrailStepSkillOrThrow(
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
  agentTargets: readonly string[],
): Promise<boolean> {
  try {
    return await installPackagedTrailStepSkills(scope, context, agentTargets);
  } catch (error) {
    throw new CliUsageError(
      `Failed to install TrailStep usage and authoring skills after writing TrailStep agent config: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}

interface InstalledProviderSnapshot {
  readonly snapshot: PackageInstallSnapshot;
  readonly packageName: string;
}

type InitAgentSelection =
  | {
      readonly prompts: TrailStepCliPrompts;
      readonly defaults?: undefined;
    }
  | {
      readonly prompts?: undefined;
      readonly defaults: ConfigureLiteralAgentTargetDefaults;
    };

function requireInitPrompts(context: CliCommandContext): TrailStepCliPrompts {
  if (context.prompts === undefined) {
    throw new CliUsageError(HEADLESS_INIT_PROVIDER_REQUIRES_YES);
  }
  return context.prompts;
}

async function runAgentSetupWithOfficialProviderRegistration(options: {
  readonly config: Record<string, unknown>;
  readonly agentName: string;
  readonly scope: WorkflowRegistryScope;
  readonly context: CliCommandContext;
  readonly installedProviderSnapshots: InstalledProviderSnapshot[];
  readonly agentSelection: InitAgentSelection;
}): Promise<Record<string, unknown>> {
  const projectRoot = (await projectScopeLocation(options.context)).projectRoot;
  const commonOptions = {
    config: options.config,
    agentName: options.agentName,
    providerChoices: PROVIDER_CHOICES,
    cwd: projectRoot,
    io: options.context.io,
    packageCommandRunner: options.context.packageCommandRunner,
    env: options.context.env ?? {},
  };
  const setup =
    options.agentSelection.defaults !== undefined
      ? await runAgentSetupWizard({
          ...commonOptions,
          defaults: options.agentSelection.defaults,
        })
      : await runAgentSetupWizard({
          ...commonOptions,
          prompts: options.agentSelection.prompts,
        });
  return isOfficialProviderPackageName(setup.providerSelection)
    ? await registerOfficialProviderPackage(
        setup.config,
        setup.providerSelection,
        options.scope,
        options.context,
        projectRoot,
        options.installedProviderSnapshots,
      )
    : setup.config;
}

async function registerOfficialProviderPackage(
  config: Record<string, unknown>,
  packageName: string,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
  projectRoot: string,
  installedProviderSnapshots: InstalledProviderSnapshot[],
): Promise<Record<string, unknown>> {
  const installRoot = packageInstallRootForScope(scope, {
    projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  const installSnapshot = await createPackageInstallSnapshot({ installRoot, packageName });
  let installed: Awaited<ReturnType<typeof installPackage>>;
  try {
    installed = await installPackage({
      scope,
      projectRoot,
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
      packageSpec: packageName,
      saveType: "dependencies",
      ...(context.packageCommandRunner === undefined
        ? {}
        : { packageCommandRunner: context.packageCommandRunner }),
    });
  } catch (error) {
    await reportPackageInstallRollback(installSnapshot, packageName, scope, context.io);
    if (error instanceof PackageInstallError) {
      throw new CliUsageError(
        `Package install failed for ${packageName} with exit code ${error.exitCode}.${error.stderr ? `\n${error.stderr}` : ""}`,
      );
    }
    throw error;
  }

  let provider: Awaited<ReturnType<typeof loadProviderPackage>>;
  try {
    provider = await loadProviderPackage(
      installedPackageDirectoryPath(installed.installRoot, packageName),
    );
  } catch (error) {
    await reportPackageInstallRollback(installSnapshot, packageName, scope, context.io);
    throw error;
  }
  installedProviderSnapshots.push({ snapshot: installSnapshot, packageName });
  const providers = toMutableRecord(config.providers);
  providers[provider.manifest.id] = {
    source: {
      type: "npm",
      packageName,
      spec: packageName,
      ...(provider.version === undefined ? {} : { resolvedVersion: provider.version }),
    },
    manifest: provider.manifest,
  };
  return { ...config, providers };
}

async function shouldConfigureAnotherAgent(context: CliCommandContext): Promise<boolean> {
  if (context.prompts === undefined) {
    return false;
  }
  if (context.prompts.confirm !== undefined) {
    return context.prompts.confirm("Configure another agent?");
  }
  return (
    (await promptSelect(
      "Configure another agent?",
      ["no", "yes"] as const,
      context.prompts,
      "trailstep init requires a yes/no answer.",
    )) === "yes"
  );
}
