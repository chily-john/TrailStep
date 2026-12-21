import { refreshRegisteredWorkflowMcpTools } from "../../../agents/mcp/registration/registration.js";
import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import {
  CliUsageError,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import type { ConfigScopePlan } from "../../../project/config/config.js";
import {
  mutateConfigScope,
  mutateConfigScopes,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { promptSelect, promptText, promptYesNo } from "../../../project/prompts/prompts.js";
import { projectScopeLocation } from "../../../project/scope/scope.js";
import type { WorkflowRegistryContext } from "../../../workflow-vocabulary/workflow-vocabulary.js";
import {
  describeWorkflow,
  listWorkflowCatalog,
  type WorkflowListEntry,
  type WorkflowListPayload,
} from "../../../workflows/catalog/catalog.js";
import { discoverWorkflows } from "../../../workflows/discovery/discovery.js";
import {
  cleanupRemovedWorkflowPackageInstall,
  reportRemovedWorkflowPackageInstallCleanup,
} from "../../../workflows/packages/packages.js";
import {
  assertNamespaceMatchesScope,
  assertValidRegistrationName,
  deleteWorkflowRegistryEntryFromConfig,
  findExistingRegistrationScope,
  listRegisteredWorkflowEntries,
  moveWorkflowRegistryEntryInConfig,
  type RegisteredWorkflowEntry,
} from "../../../workflows/registry/registry.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import { warnIfGeneratedSkillDirectoryExists } from "../../../workflows/skills/skills.js";

type WorkflowsCommandArgs =
  | { readonly action?: never }
  | {
      readonly action: "list";
      readonly query?: string;
      readonly tag?: string;
      readonly limit?: string;
      readonly cursor?: string;
      readonly detail?: string;
      readonly json: boolean;
    }
  | { readonly action: "describe"; readonly ref: string; readonly json: boolean };

const SCOPE_HEADINGS: readonly {
  readonly scope: RegisteredWorkflowEntry["scope"];
  readonly heading: string;
}[] = [
  { scope: "local", heading: "local" },
  { scope: "project", heading: "project (shared)" },
  { scope: "global", heading: "global" },
];

const NAMESPACE_PRESETS = ["local", "project", "global"] as const;
const CUSTOM_NAMESPACE_OPTION = "Type a new namespace...";
const REMOVE_OPTION = "Remove";
const BACK_OPTION = "Back to workflow list";
const EXIT_OPTION = "Exit";
const usageHint = "trailstep workflows requires an interactive session.";

type PageBOutcome = "back" | "exit";

export const workflowsCommand: CliCommand<WorkflowsCommandArgs> = {
  name: "workflows",
  parseArgs(argv: readonly string[]): WorkflowsCommandArgs {
    const rest = argv[0] === "workflows" ? argv.slice(1) : argv;
    if (rest.length === 0) {
      return {};
    }

    const [first, ...tail] = rest;
    if (first === "list") {
      const flags = parseCommandFlags(tail, {
        commandLabel: "trailstep workflows list",
        booleanFlags: ["--json"],
        valueFlags: ["--query", "--tag", "--limit", "--cursor", "--detail"],
      });
      return {
        action: "list",
        json: flags.json === "true",
        ...(flags.query === undefined ? {} : { query: flags.query }),
        ...(flags.tag === undefined ? {} : { tag: flags.tag }),
        ...(flags.limit === undefined ? {} : { limit: flags.limit }),
        ...(flags.cursor === undefined ? {} : { cursor: flags.cursor }),
        ...(flags.detail === undefined ? {} : { detail: flags.detail }),
      };
    }

    if (first === "describe") {
      const positionals: string[] = [];
      const flags = parseCommandFlags(tail, {
        commandLabel: "trailstep workflows describe",
        booleanFlags: ["--json"],
        valueFlags: [],
        positionals,
      });
      if (positionals.length !== 1) {
        throw new CliUsageError("Usage: trailstep workflows describe <ref> [--json]");
      }
      return {
        action: "describe",
        ref: positionals[0] as string,
        json: flags.json === "true",
      };
    }

    throw new CliUsageError(`Unknown option for trailstep workflows: ${rest.join(" ")}`);
  },
  async run(args: WorkflowsCommandArgs, context: CliCommandContext): Promise<number> {
    if (args.action === "list") {
      return runWorkflowsList(args, context);
    }
    if (args.action === "describe") {
      return runWorkflowsDescribe(args, context);
    }

    const registryContext: WorkflowRegistryContext = await projectScopeLocation(context);

    for (;;) {
      const entries = await listRegisteredWorkflowEntries(registryContext);
      const discovered = await discoverWorkflows({ cwd: registryContext.projectRoot });

      if (entries.length === 0) {
        context.io.writeLine("No registered workflows to edit.");
        for (const workflow of discovered) {
          context.io.writeLine(workflow.id);
        }
        return 0;
      }

      for (const { scope, heading } of SCOPE_HEADINGS) {
        printScopeGroup(
          context,
          heading,
          entries.filter((entry) => entry.scope === scope),
        );
      }
      if (discovered.length > 0) {
        context.io.writeLine("");
        context.io.writeLine("Discoverable workflow packages:");
        for (const workflow of discovered) {
          context.io.writeLine(`  ${workflow.id}`);
        }
      }

      const labels = entries.map((entry) => `${entry.scope}: ${formatRegisteredEntry(entry)}`);
      const selectedLabel = await promptSelect(
        "Select a workflow to edit",
        labels,
        context.prompts,
        usageHint,
      );
      const selected = entries[labels.indexOf(selectedLabel)];
      if (selected === undefined) {
        throw new CliUsageError(`Invalid selection: ${selectedLabel}`);
      }

      const outcome = await runEntryFlow(selected, context, registryContext);
      if (outcome === "exit") {
        return 0;
      }
    }
  },
};

async function runWorkflowsList(
  args: Extract<WorkflowsCommandArgs, { readonly action: "list" }>,
  context: CliCommandContext,
): Promise<number> {
  const location = await projectScopeLocation(context);
  const payload = await listWorkflowCatalog({
    cwd: context.cwd,
    projectRoot: location.projectRoot,
    ...(location.homeDir === undefined ? {} : { homeDir: location.homeDir }),
    ...(args.query === undefined ? {} : { query: args.query }),
    ...(args.tag === undefined ? {} : { tag: args.tag }),
    ...(args.limit === undefined ? {} : { limit: args.limit }),
    ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    ...(args.detail === undefined ? {} : { detail: args.detail }),
  });
  if (args.json) {
    return emitMachineSuccess(context.io, payload);
  }
  writeHumanList(context, payload);
  return 0;
}

async function runWorkflowsDescribe(
  args: Extract<WorkflowsCommandArgs, { readonly action: "describe" }>,
  context: CliCommandContext,
): Promise<number> {
  const location = await projectScopeLocation(context);
  const payload = await describeWorkflow({
    ref: args.ref,
    cwd: context.cwd,
    projectRoot: location.projectRoot,
    ...(location.homeDir === undefined ? {} : { homeDir: location.homeDir }),
  });
  if (args.json) {
    return emitMachineSuccess(context.io, payload);
  }
  writeHumanDescribe(context, payload);
  return 0;
}

function writeHumanList(context: CliCommandContext, payload: WorkflowListPayload): void {
  if (payload.workflows.length === 0) {
    context.io.writeLine("No registered workflows matched.");
    return;
  }
  for (const entry of payload.workflows) {
    const tags = entry.tags === undefined ? "" : ` [${entry.tags.join(", ")}]`;
    const inputs = entry.hasInputs
      ? ` (inputs: ${(entry.requiredInputs ?? []).join(", ") || "optional"})`
      : "";
    const description = entry.description.length > 0 ? entry.description : "(no description)";
    context.io.writeLine(`${entry.ref}${tags}${inputs} — ${description}`);
    if (entry.inputSchema !== undefined || entry.exampleInput !== undefined) {
      context.io.writeLine(`  inputSchema: ${JSON.stringify(entry.inputSchema ?? null)}`);
      context.io.writeLine(`  exampleInput: ${JSON.stringify(entry.exampleInput ?? {})}`);
    }
  }
  if (payload.nextCursor !== null) {
    context.io.writeLine(`Next cursor: ${payload.nextCursor}`);
  }
}

function writeHumanDescribe(context: CliCommandContext, entry: WorkflowListEntry): void {
  const description = entry.description.length > 0 ? entry.description : "(no description)";
  context.io.writeLine(`ref: ${entry.ref}`);
  context.io.writeLine(`name: ${entry.name}`);
  context.io.writeLine(`description: ${description}`);
  if (entry.tags !== undefined) {
    context.io.writeLine(`tags: ${entry.tags.join(", ")}`);
  }
  context.io.writeLine(`hasInputs: ${entry.hasInputs}`);
  if (entry.hasInputs) {
    context.io.writeLine(`requiredInputs: ${(entry.requiredInputs ?? []).join(", ")}`);
    context.io.writeLine(`inputSchema: ${JSON.stringify(entry.inputSchema ?? null, null, 2)}`);
    context.io.writeLine(`exampleInput: ${JSON.stringify(entry.exampleInput ?? {}, null, 2)}`);
  }
}

function printScopeGroup(
  context: CliCommandContext,
  heading: string,
  entries: readonly RegisteredWorkflowEntry[],
): void {
  if (entries.length === 0) {
    return;
  }
  context.io.writeLine(`${heading}:`);
  for (const entry of entries) {
    context.io.writeLine(`  ${formatRegisteredEntry(entry)}`);
  }
}

function formatRegisteredEntry(entry: RegisteredWorkflowEntry): string {
  const base = `${entry.namespace}/${entry.name} -> ${entry.targetRef}`;
  const packageSummary = formatPackageMetadataSummary(entry);
  return packageSummary === undefined ? base : `${base} (${packageSummary})`;
}

function formatPackageMetadataSummary(entry: RegisteredWorkflowEntry): string | undefined {
  const metadata = packageMetadataForDisplay(entry);
  if (metadata === undefined) {
    return undefined;
  }

  const parts = [
    `sourceType: ${metadata.sourceType}`,
    `packageName: ${metadata.packageName}`,
    `requestedSpec: ${metadata.requestedSpec}`,
    `installScope: ${metadata.installScope}`,
  ];
  if (metadata.installOwnership !== undefined) {
    parts.push(`installOwnership: ${metadata.installOwnership}`);
  }
  if (metadata.sourceType === "github" && metadata.githubRef !== undefined) {
    parts.push(`githubRef: ${metadata.githubRef}`);
  }
  return parts.join(", ");
}

function packageMetadataForDisplay(
  entry: RegisteredWorkflowEntry,
): RegisteredWorkflowEntry["packageMetadata"] {
  const metadata = entry.packageMetadata;
  if (metadata === undefined) {
    return undefined;
  }

  if (metadata.targetRef !== entry.targetRef || metadata.installScope !== entry.scope) {
    return undefined;
  }

  const requiredTextFields = [
    metadata.packageName,
    metadata.requestedSpec,
    metadata.requestedRange,
    metadata.targetRef,
    metadata.workflowName,
    metadata.exportName,
  ];
  if (requiredTextFields.some((value) => value.trim().length === 0)) {
    return undefined;
  }

  return metadata;
}

async function runEntryFlow(
  initialSelected: RegisteredWorkflowEntry,
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<PageBOutcome> {
  let selected = initialSelected;

  for (;;) {
    context.io.writeLine(selected.targetRef);
    const packageSummary = formatPackageMetadataSummary(selected);
    if (packageSummary !== undefined) {
      context.io.writeLine(packageSummary);
    }
    context.io.writeLine(dim(await describeRegisteredWorkflow(selected, context)));
    context.io.writeLine("");

    const namespaceLabel = `Namespace: ${selected.namespace}`;
    const nameLabel = `Name: ${selected.name}`;
    const choice = await promptSelect(
      "Select an action",
      [namespaceLabel, nameLabel, REMOVE_OPTION, BACK_OPTION, EXIT_OPTION],
      context.prompts,
      usageHint,
    );

    if (choice === BACK_OPTION) {
      return "back";
    }
    if (choice === EXIT_OPTION) {
      return "exit";
    }
    if (choice === REMOVE_OPTION) {
      const removed = await removeSelectedEntry(selected, context, registryContext);
      if (removed) {
        return "back";
      }
      continue;
    }

    const updated =
      choice === namespaceLabel
        ? await editNamespace(selected, context, registryContext)
        : await editName(selected, context, registryContext);
    if (updated !== undefined) {
      selected = updated;
    }
  }
}

async function describeRegisteredWorkflow(
  entry: RegisteredWorkflowEntry,
  context: CliCommandContext,
): Promise<string> {
  try {
    const location = await projectScopeLocation(context);
    const resolved = await resolveWorkflowReference(`${entry.namespace}/${entry.name}`, {
      cwd: context.cwd,
      projectRoot: location.projectRoot,
      homeDir: location.homeDir,
    });
    const description = resolved?.workflow?.description;
    return description ?? "(no description)";
  } catch {
    return "(no description)";
  }
}

function dim(text: string): string {
  return `\x1b[2m${text}\x1b[22m`;
}

async function removeSelectedEntry(
  selected: RegisteredWorkflowEntry,
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<boolean> {
  const confirmed = await promptYesNo(
    `Remove ${selected.scope}: ${selected.namespace}/${selected.name}? This cannot be undone.`,
    context.prompts,
    "Confirmation required.",
  );
  if (!confirmed) {
    context.io.writeLine("Cancelled.");
    return false;
  }

  const result = await mutateConfigScope(selected.scope, registryContext, (config) =>
    deleteWorkflowRegistryEntryFromConfig(config, selected.namespace, selected.name),
  );
  writeConfigScopeErrors(context.io, result.errors);

  context.io.writeLine(
    `Removed ${selected.namespace}/${selected.name} from ${selected.scope} config.`,
  );
  reportRemovedWorkflowPackageInstallCleanup(
    await cleanupRemovedWorkflowPackageInstall({
      removedEntry: selected,
      projectRoot: registryContext.projectRoot,
      homeDir: context.homeDir,
      packageCommandRunner: context.packageCommandRunner,
    }),
    context.io,
  );
  await warnIfGeneratedSkillDirectoryExists(context, selected.namespace, selected.name);
  await refreshMcpToolJsonForRegistryChange(context, registryContext);
  return true;
}

async function editNamespace(
  selected: RegisteredWorkflowEntry,
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<RegisteredWorkflowEntry | undefined> {
  const namespaceChoice = await promptSelect(
    "New namespace",
    [...NAMESPACE_PRESETS, CUSTOM_NAMESPACE_OPTION],
    context.prompts,
    usageHint,
  );
  const newNamespace =
    namespaceChoice === CUSTOM_NAMESPACE_OPTION
      ? await promptText("New namespace", undefined, context.prompts, "New namespace is required.")
      : namespaceChoice;

  return applyRename(selected, newNamespace, selected.name, context, registryContext);
}

async function editName(
  selected: RegisteredWorkflowEntry,
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<RegisteredWorkflowEntry | undefined> {
  const newName = await promptText("New name", undefined, context.prompts, "New name is required.");
  return applyRename(selected, selected.namespace, newName, context, registryContext);
}

async function applyRename(
  selected: RegisteredWorkflowEntry,
  newNamespace: string,
  newName: string,
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<RegisteredWorkflowEntry | undefined> {
  assertValidRegistrationName(newNamespace);
  assertValidRegistrationName(newName);
  assertNamespaceMatchesScope(newNamespace, selected.scope);

  const isRenamingInPlace = newNamespace === selected.namespace && newName === selected.name;
  if (isRenamingInPlace) {
    return selected;
  }

  const collisionScope = await findExistingRegistrationScope(
    newNamespace,
    newName,
    selected.scope,
    registryContext,
  );

  if (collisionScope !== undefined) {
    const overwrite = await promptYesNo(
      `${newNamespace}/${newName} already exists in ${collisionScope} config. Overwrite?`,
      context.prompts,
      "Confirmation required.",
    );
    if (!overwrite) {
      context.io.writeLine("Cancelled.");
      return undefined;
    }
  }

  const plans: ConfigScopePlan[] = [
    {
      scope: selected.scope,
      mutate: (config) =>
        moveWorkflowRegistryEntryInConfig(
          config,
          selected.namespace,
          selected.name,
          newNamespace,
          newName,
          selected.targetRef,
        ),
    },
  ];
  if (collisionScope !== undefined && collisionScope !== selected.scope) {
    plans.push({
      scope: collisionScope,
      mutate: (config) => deleteWorkflowRegistryEntryFromConfig(config, newNamespace, newName),
    });
  }
  const result = await mutateConfigScopes({ ...registryContext, plans });
  writeConfigScopeErrors(context.io, result.errors);

  context.io.writeLine(
    `Renamed ${selected.scope}: ${selected.namespace}/${selected.name} -> ${newNamespace}/${newName}`,
  );
  if (collisionScope !== undefined && collisionScope !== selected.scope) {
    context.io.writeLine(
      `Removed colliding ${newNamespace}/${newName} from ${collisionScope} config.`,
    );
  }
  await refreshMcpToolJsonForRegistryChange(context, registryContext);

  return selected.packageMetadata === undefined
    ? {
        scope: selected.scope,
        namespace: newNamespace,
        name: newName,
        targetRef: selected.targetRef,
      }
    : {
        scope: selected.scope,
        namespace: newNamespace,
        name: newName,
        targetRef: selected.targetRef,
        packageMetadata: selected.packageMetadata,
      };
}

/**
 * Regenerates generated MCP tool JSON for the current registry and prunes
 * orphaned TrailStep-owned files after an interactive rename/remove, matching
 * the refresh/prune pass used by `trailstep update --workflows` and MCP startup.
 * Failures are reported as warnings and never fail the edit.
 */
async function refreshMcpToolJsonForRegistryChange(
  context: CliCommandContext,
  registryContext: WorkflowRegistryContext,
): Promise<void> {
  const result = await refreshRegisteredWorkflowMcpTools({
    cwd: registryContext.projectRoot,
    ...(registryContext.homeDir === undefined ? {} : { homeDir: registryContext.homeDir }),
  });
  for (const failure of result.failures) {
    context.io.writeError(
      `Warning: could not refresh MCP tool JSON for ${failure.registeredRef}: ${failure.message}`,
    );
  }
  if (result.generated.length > 0) {
    context.io.writeLine(
      `Refreshed MCP tool JSON for ${result.generated.length} registered workflow(s).`,
    );
  }
  if (result.pruned.length > 0) {
    context.io.writeLine(
      `Pruned ${result.pruned.length} orphaned TrailStep MCP tool JSON file(s).`,
    );
  }
}
