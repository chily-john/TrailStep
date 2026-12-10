import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parseCommandFlags } from "../../../command-contract/flags.js";
import type { WorkflowRegistryScope } from "../../../workflows/registry/registry.js";

import { type AgentCommandArgs, THINKING_CHOICES } from "./agents-command.types.js";

export function parseAgentsCommandArgs(argv: readonly string[]): AgentCommandArgs {
  if (argv[0] !== "agents") {
    throw new CliUsageError("Expected agents command.");
  }

  const action = argv[1];
  if (action === "set") {
    return parseSetArgs(argv.slice(2));
  }
  if (action === "delete") {
    return parseDeleteArgs(argv.slice(2));
  }
  if (action === "rename") {
    return parseRenameArgs(argv.slice(2));
  }
  if (action === "explain") {
    return parseExplainArgs(argv.slice(2));
  }
  if (action === undefined) {
    return { action: "interactive" };
  }

  throw new CliUsageError(
    "trailstep agents requires set, delete, rename, explain, or no subcommand for interactive mode.",
  );
}

function parseSetArgs(argv: readonly string[]): AgentCommandArgs {
  const [name, ...flagsArgv] = argv;
  assertAgentName(name, "trailstep agents set requires <name>.");
  const flags = parseCommandFlags(flagsArgv, {
    commandLabel: "trailstep agents",
    valueFlags: ["--provider", "--model", "--thinking", "--scope"],
    allowEmptyValue: true,
  });
  const scope = parseRequiredScope(
    flags.scope,
    "trailstep agents set requires --scope <local|project|global>.",
  );
  const provider = parseRequiredFlag(
    flags.provider,
    "trailstep agents set requires --provider <provider>.",
  );
  const model = parseOptionalTrimmedFlag(flags.model);
  const thinking = parseThinking(flags.thinking);

  return {
    action: "set",
    name,
    provider,
    ...(model === undefined ? {} : { model }),
    ...(thinking === undefined ? {} : { thinking }),
    scope,
  };
}

function parseDeleteArgs(argv: readonly string[]): AgentCommandArgs {
  const [name, ...flagsArgv] = argv;
  assertAgentName(name, "trailstep agents delete requires <name>.");
  const flags = parseCommandFlags(flagsArgv, {
    commandLabel: "trailstep agents",
    valueFlags: ["--scope"],
    allowEmptyValue: true,
  });
  return {
    action: "delete",
    name,
    scope: parseRequiredScope(
      flags.scope,
      "trailstep agents delete requires --scope <local|project|global>.",
    ),
  };
}

function parseRenameArgs(argv: readonly string[]): AgentCommandArgs {
  const [oldName, newName, ...flagsArgv] = argv;
  assertAgentName(oldName, "trailstep agents rename requires <old>.");
  assertAgentName(newName, "trailstep agents rename requires <new>.");
  if (oldName === newName) {
    throw new CliUsageError("trailstep agents rename requires different old and new names.");
  }
  const flags = parseCommandFlags(flagsArgv, {
    commandLabel: "trailstep agents",
    valueFlags: ["--scope"],
    allowEmptyValue: true,
  });
  return {
    action: "rename",
    oldName,
    newName,
    scope: parseRequiredScope(
      flags.scope,
      "trailstep agents rename requires --scope <local|project|global>.",
    ),
  };
}

function parseExplainArgs(argv: readonly string[]): AgentCommandArgs {
  const [name, ...flagsArgv] = argv;
  assertAgentName(name, "trailstep agents explain requires <name>.");
  const flags = parseCommandFlags(flagsArgv, {
    commandLabel: "trailstep agents",
    valueFlags: ["--scope"],
    allowEmptyValue: true,
  });
  if (name.includes("/")) {
    return { action: "explain-workflow", workflowRef: name };
  }
  // `--scope` stays accepted (and is honoured when present) so existing scripts keep working,
  // but it is no longer required: `explain` reports the merged effective config across global,
  // project and local, which is what the runtime actually resolves.
  const scope =
    flags.scope === undefined
      ? undefined
      : parseRequiredScope(
          flags.scope,
          "trailstep agents explain requires --scope <local|project|global>.",
        );
  return {
    action: "explain",
    name,
    ...(scope === undefined ? {} : { scope }),
  };
}

export function parseRequiredScope(
  value: string | undefined,
  missingMessage: string,
): WorkflowRegistryScope {
  const scope = parseRequiredFlag(value, missingMessage);
  if (scope !== "local" && scope !== "project" && scope !== "global") {
    throw new CliUsageError(
      "trailstep agents requires --scope local, --scope project, or --scope global.",
    );
  }
  return scope;
}

function parseRequiredFlag(value: string | undefined, message: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new CliUsageError(message);
  }
  return value;
}

function parseOptionalTrimmedFlag(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parseThinking(value: string | undefined): (typeof THINKING_CHOICES)[number] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!THINKING_CHOICES.includes(value as (typeof THINKING_CHOICES)[number])) {
    throw new CliUsageError(`Invalid thinking value: ${value}`);
  }
  return value as (typeof THINKING_CHOICES)[number];
}

export function assertAgentName(
  value: string | undefined,
  message: string,
): asserts value is string {
  if (value === undefined || value.trim().length === 0 || value.startsWith("--")) {
    throw new CliUsageError(message);
  }
}
