import { join } from "node:path";

import { runAgentSetupWizard } from "../../../agents/config/config.js";
import { offerMcpRegistration } from "../../../agents/mcp/registration/registration.js";
import {
  createPackagedTrailStepSkillInstallationMarkers,
  hasCurrentTrailStepSkillInstallationMarkers,
  installPackagedTrailStepSkills,
  type PackagedTrailStepSkillName,
  setTrailStepSkillInstallationMarkers,
  type TrailStepSkillInstallationMarker,
  trailStepSkillInstallTargetForScope,
} from "../../../agents/trailstep-skill/trailstep-skill.js";
import type {
  CliCommand,
  CliCommandContext,
  TrailStepCliPrompts,
} from "../../../command-contract/command-contract.js";
import { CliUsageError, parseCommandFlags } from "../../../command-contract/command-contract.js";
import {
  createPackageAddCommand,
  defaultPackageCommandRunner,
  detectPackageManager,
  isPnpmWorkspaceRoot,
} from "../../../packages/installer/installer.js";
import {
  isOfficialProviderPackageName,
  loadProviderPackage,
  OFFICIAL_PROVIDER_PACKAGES,
} from "../../../packages/providers/providers.js";
import {
  configScopePath,
  loadConfigScope,
  mutateConfigScope,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { promptSelect, promptText } from "../../../project/prompts/prompts.js";
import { projectScopeLocation } from "../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../workflow-vocabulary/workflow-vocabulary.js";

type SkillInstallMode = "prompt" | "install" | "skip";

interface InitCommandArgs {
  readonly scope?: WorkflowRegistryScope;
  readonly skillInstallMode: SkillInstallMode;
}

const SCOPE_PROMPT_LABEL = "Where should agent config be written?";
const SKILL_INSTALL_PROMPT_LABEL = "Install the TrailStep usage and authoring skills?";
const STORAGE_LIFECYCLE_PROMPT_LABEL = "Configure recommended run artifact lifecycle storage?";
const OFFICIAL_PROVIDER_ADD_GUIDANCE =
  "Don't see your provider? Add any TrailStep-compatible provider manifest/package with trailstep providers add <path-or-package>.";
const PROVIDER_CHOICES = OFFICIAL_PROVIDER_PACKAGES.map((provider) => provider.packageName).sort();

export const initCommand: CliCommand<InitCommandArgs> = {
  name: "init",
  parseArgs(argv: readonly string[]): InitCommandArgs {
    if (argv[0] !== "init") {
      throw new CliUsageError("Expected init command.");
    }

    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep init",
      booleanFlags: ["--install-skill", "--no-install-skill"],
      valueFlags: ["--scope"],
    });
    const scope = flags.scope;
    if (scope !== undefined && scope !== "local" && scope !== "project" && scope !== "global") {
      throw new CliUsageError(
        "trailstep init requires --scope local, --scope project, or --scope global.",
      );
    }

    return {
      ...(scope === undefined ? {} : { scope }),
      skillInstallMode: resolveSkillInstallMode(flags),
    };
  },
  async run(args: InitCommandArgs, context: CliCommandContext): Promise<number> {
    const scope =
      args.scope ??
      (await promptSelect(
        SCOPE_PROMPT_LABEL,
        ["local", "project", "global"] as const,
        context.prompts,
        "trailstep init requires --scope <local|project|global> when prompts are unavailable.",
      ));

    if (context.prompts === undefined) {
      throw new CliUsageError("trailstep init requires prompts to configure an agent target.");
    }

    const location = await projectScopeLocation(context);
    const projectRoot = location.projectRoot;
    const configPath = configScopePath(scope, location);
    const config = (await loadConfigScope(scope, location)).value ?? {};
    context.io.writeLine(OFFICIAL_PROVIDER_ADD_GUIDANCE);
    let nextConfig = await runAgentSetupWithOfficialProviderRegistration({
      config,
      agentName: "default",
      context,
    });

    while (await shouldConfigureAnotherAgent(context)) {
      const name = await promptText(
        "Agent name",
        undefined,
        context.prompts,
        "trailstep init requires an agent name.",
      );
      nextConfig = await runAgentSetupWithOfficialProviderRegistration({
        config: nextConfig,
        agentName: name,
        context,
      });
    }

    nextConfig = await configureStorageLifecyclePreset(nextConfig, context);

    const configResult = await mutateConfigScope(scope, location, () => nextConfig);
    writeConfigScopeErrors(context.io, configResult.errors);
    context.io.writeLine(`Wrote TrailStep agent config to ${configPath}.`);

    if (args.skillInstallMode !== "skip") {
      const skillMarkers = await createPackagedTrailStepSkillInstallationMarkers(
        trailStepSkillInstallTargetForScope(scope),
      );
      if (await hasTrackedTrailStepSkillInstallation(scope, context, skillMarkers)) {
        context.io.writeLine("TrailStep usage and authoring skills are already installed.");
      } else if (await shouldInstallSkill(args.skillInstallMode, context)) {
        await installTrailStepSkillOrThrow(scope, context);
        await markTrailStepSkillInstalled(scope, context, skillMarkers);
        context.io.writeLine("Installed TrailStep usage and authoring skills.");
      }
    }

    await offerMcpRegistration({
      projectDir: projectRoot,
      io: context.io,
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

async function configureStorageLifecyclePreset(
  config: Record<string, unknown>,
  context: CliCommandContext,
): Promise<Record<string, unknown>> {
  const shouldConfigure = context.prompts?.confirm
    ? await context.prompts.confirm(STORAGE_LIFECYCLE_PROMPT_LABEL)
    : (await promptSelect(
        STORAGE_LIFECYCLE_PROMPT_LABEL,
        ["no", "yes"] as const,
        context.prompts,
        "trailstep init requires a yes/no answer.",
      )) === "yes";
  if (!shouldConfigure) {
    return config;
  }
  const storage = toMutableRecord(config.storage);
  storage.lifecycle = {
    ...toMutableRecord(toMutableRecord(config.storage).lifecycle),
    enabled: true,
    compressAfter: "7d",
    deleteAfter: "30d",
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
  return scope === "global" ? ["global"] : ["local", "project", "global"];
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
): Promise<void> {
  try {
    await installPackagedTrailStepSkills(scope, context);
  } catch (error) {
    throw new CliUsageError(
      `Failed to install TrailStep usage and authoring skills after writing TrailStep agent config: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}

async function runAgentSetupWithOfficialProviderRegistration(options: {
  readonly config: Record<string, unknown>;
  readonly agentName: string;
  readonly context: CliCommandContext;
}): Promise<Record<string, unknown>> {
  const basePrompts = options.context.prompts;
  if (basePrompts === undefined) {
    throw new CliUsageError("trailstep init requires prompts to configure an agent target.");
  }

  let selectedProvider: string | undefined;
  const prompts = wrapPromptsWithProviderCapture(basePrompts, (selection) => {
    selectedProvider = selection;
  });
  const projectRoot = (await projectScopeLocation(options.context)).projectRoot;
  const nextConfig = await runAgentSetupWizard({
    config: options.config,
    agentName: options.agentName,
    prompts,
    providerChoices: PROVIDER_CHOICES,
    cwd: projectRoot,
    io: options.context.io,
    packageCommandRunner: options.context.packageCommandRunner,
    env: options.context.env ?? {},
  });
  return selectedProvider !== undefined && isOfficialProviderPackageName(selectedProvider)
    ? await registerOfficialProviderPackage(
        nextConfig,
        selectedProvider,
        options.context,
        projectRoot,
      )
    : nextConfig;
}

function wrapPromptsWithProviderCapture(
  prompts: TrailStepCliPrompts,
  onProviderSelected: (selection: string) => void,
): TrailStepCliPrompts {
  return {
    ...prompts,
    async select(label, choices) {
      const selection = await prompts.select(label, choices);
      if (label === "Provider") {
        onProviderSelected(selection);
      }
      return selection;
    },
  };
}

async function registerOfficialProviderPackage(
  config: Record<string, unknown>,
  packageName: string,
  context: CliCommandContext,
  projectRoot: string,
): Promise<Record<string, unknown>> {
  const packageManager = await detectPackageManager({ cwd: projectRoot });
  const command = createPackageAddCommand({
    packageManager: packageManager.name,
    saveType: "dependencies",
    packageSpec: packageName,
    workspaceRoot:
      packageManager.name === "pnpm" ? await isPnpmWorkspaceRoot({ cwd: projectRoot }) : false,
  });
  const runner = context.packageCommandRunner ?? defaultPackageCommandRunner;
  const result = await runner({ command: command.command, args: command.args, cwd: projectRoot });
  if (result.exitCode !== 0) {
    throw new CliUsageError(
      `Package install failed for ${packageName} with exit code ${result.exitCode}.${result.stderr ? `\n${result.stderr}` : ""}`,
    );
  }

  const provider = await loadProviderPackage(
    join(projectRoot, "node_modules", ...packageName.split("/")),
  );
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

function toMutableRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.assign(Object.create(null) as Record<string, unknown>, value)
    : (Object.create(null) as Record<string, unknown>);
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
