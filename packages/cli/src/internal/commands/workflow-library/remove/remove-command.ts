import { rm } from "node:fs/promises";
import { findMcpToolJsonsToRemoveForRegistration } from "../../../agents/mcp/tool-json/tool-json.js";
import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError, parseCommandFlags } from "../../../command-contract/command-contract.js";
import {
  type ConfigScopeLocation,
  loadConfigScope,
  mutateConfigScope,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { projectScope } from "../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../workflow-vocabulary/workflow-vocabulary.js";
import {
  cleanupRemovedWorkflowPackageInstall,
  reportRemovedWorkflowPackageInstallCleanup,
} from "../../../workflows/packages/packages.js";
import {
  deleteWorkflowRegistryEntryFromConfig,
  listRegisteredWorkflowEntries,
  type RegisteredWorkflowEntry,
  toMutableWorkflowRegistry,
} from "../../../workflows/registry/registry.js";
import { warnIfGeneratedSkillDirectoryExists } from "../../../workflows/skills/skills.js";

interface RemoveCommandArgs {
  readonly ref: string;
  readonly scope?: WorkflowRegistryScope;
}

const ALL_SCOPES: readonly WorkflowRegistryScope[] = ["local", "project", "global"];

export const removeCommand: CliCommand<RemoveCommandArgs> = {
  name: "remove",
  parseArgs(argv: readonly string[]): RemoveCommandArgs {
    if (argv[0] !== "remove") {
      throw new CliUsageError("Expected remove command.");
    }

    const ref = argv[1];
    if (!ref) {
      throw new CliUsageError("trailstep remove requires <namespace>/<name>.");
    }

    const flags = parseCommandFlags(argv.slice(2), {
      commandLabel: "trailstep remove",
      valueFlags: ["--scope"],
    });
    const scope = flags.scope;
    if (scope !== undefined && scope !== "local" && scope !== "project" && scope !== "global") {
      throw new CliUsageError(
        "trailstep remove requires --scope local, --scope project, or --scope global.",
      );
    }

    return { ref, ...(scope === undefined ? {} : { scope }) };
  },
  async run(args: RemoveCommandArgs, context: CliCommandContext): Promise<number> {
    const parsed = parseNamespaceNameRef(args.ref);
    if (parsed === undefined) {
      throw new CliUsageError(
        `Invalid workflow ref for trailstep remove: ${args.ref}. Expected <namespace>/<name>.`,
      );
    }

    const candidateScopes: readonly WorkflowRegistryScope[] =
      args.scope !== undefined ? [args.scope] : ALL_SCOPES;

    const projectRoot = (await projectScope(context)).projectRoot;
    const location: ConfigScopeLocation = { projectRoot, homeDir: context.homeDir };
    const registryContext = { projectRoot, homeDir: context.homeDir };
    const matches: WorkflowRegistryScope[] = [];
    for (const scope of candidateScopes) {
      const config = (await loadConfigScope(scope, location)).value ?? {};
      const bucket = toMutableWorkflowRegistry(config.workflows)[parsed.namespace];
      if (bucket?.[parsed.name] !== undefined) {
        matches.push(scope);
      }
    }

    if (matches.length === 0) {
      throw new CliUsageError(
        `Workflow registration not found: ${args.ref}. Checked: ${candidateScopes.join(", ")}.`,
      );
    }
    if (matches.length > 1) {
      throw new CliUsageError(
        `Workflow registration ${args.ref} exists in more than one scope (${matches.join(", ")}). ` +
          "Pass --scope to choose which one to remove.",
      );
    }

    const [scope] = matches as [WorkflowRegistryScope];
    const selectedEntry = await findRegisteredEntry(
      scope,
      parsed.namespace,
      parsed.name,
      registryContext,
    );
    const result = await mutateConfigScope(scope, location, (config) =>
      deleteWorkflowRegistryEntryFromConfig(config, parsed.namespace, parsed.name),
    );
    writeConfigScopeErrors(context.io, result.errors);

    context.io.writeLine(`Removed ${args.ref} from ${scope} config.`);
    const cleanupResult =
      selectedEntry === undefined
        ? ({ status: "none" } as const)
        : await cleanupRemovedWorkflowPackageInstall({
            removedEntry: selectedEntry,
            projectRoot,
            homeDir: context.homeDir,
            packageCommandRunner: context.packageCommandRunner,
          });
    reportRemovedWorkflowPackageInstallCleanup(cleanupResult, context.io);

    await warnIfGeneratedSkillDirectoryExists(context, parsed.namespace, parsed.name);
    await removeGeneratedMcpToolJsonIfOrphaned(
      `${parsed.namespace}/${parsed.name}`,
      parsed.name,
      registryContext,
      context,
    );

    return cleanupResult.status === "failed" ? 1 : 0;
  },
};

async function findRegisteredEntry(
  scope: WorkflowRegistryScope,
  namespace: string,
  name: string,
  registryContext: { readonly projectRoot: string; readonly homeDir?: string },
): Promise<RegisteredWorkflowEntry | undefined> {
  const entries = await listRegisteredWorkflowEntries(registryContext);
  return entries.find(
    (entry) => entry.scope === scope && entry.namespace === namespace && entry.name === name,
  );
}

/**
 * Deletes the generated `.trailstep/mcp/trst_<id>.json` once a workflow
 * registration is gone, so the MCP server stops publishing a tool for a
 * workflow that no longer resolves. Skipped while another scope still
 * registers the same ref (the tool JSON is shared by ref and still live).
 * File naming/removal rules live in tool-json/tool-generation.ts; failures here are
 * reported as warnings and never fail the remove.
 */
async function removeGeneratedMcpToolJsonIfOrphaned(
  workflowRef: string,
  registrationName: string,
  registryContext: { readonly projectRoot: string; readonly homeDir?: string },
  context: CliCommandContext,
): Promise<void> {
  const remainingEntries = await listRegisteredWorkflowEntries(registryContext);
  if (remainingEntries.some((entry) => `${entry.namespace}/${entry.name}` === workflowRef)) {
    return;
  }

  const toolJsonPaths = await findMcpToolJsonsToRemoveForRegistration({
    workflowRef,
    registrationName,
    projectDir: registryContext.projectRoot,
  });
  for (const toolJsonPath of toolJsonPaths) {
    try {
      await rm(toolJsonPath, { force: true });
    } catch (error) {
      context.io.writeError(
        `Warning: could not delete generated MCP tool JSON ${toolJsonPath}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }
}

function parseNamespaceNameRef(
  ref: string,
): { readonly namespace: string; readonly name: string } | undefined {
  const separatorIndex = ref.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === ref.length - 1) {
    return undefined;
  }
  return { namespace: ref.slice(0, separatorIndex), name: ref.slice(separatorIndex + 1) };
}
