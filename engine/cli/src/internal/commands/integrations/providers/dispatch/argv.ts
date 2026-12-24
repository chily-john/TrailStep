import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  parseCommandFlags,
} from "../../../../command-contract/command-contract.js";
import { parseOptionalTrailStepScope } from "../../../../project/scope/scope.js";

import type { ProviderCommandArgs } from "./providers-command.types.js";

export function parseProvidersCommandArgs(argv: readonly string[]): ProviderCommandArgs {
  if (argv[0] !== "providers") {
    throw new CliUsageError("Expected providers command.");
  }

  const action = argv[1];
  if (action === "inspect") {
    const manifestPath = argv[2];
    assertRequiredArg(manifestPath, "trailstep providers inspect requires <path>.");
    assertNoExtraArgs(argv.slice(3), "trailstep providers inspect");
    return { action: "inspect", path: manifestPath };
  }
  if (action === "add") {
    const manifestPath = argv[2];
    assertRequiredArg(manifestPath, "trailstep providers add requires <path>.");
    const flags = parseScopeFlags(argv.slice(3));
    return {
      action: "add",
      path: manifestPath,
      scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
    };
  }
  if (action === "list") {
    const flags = parseScopeFlags(argv.slice(2));
    return {
      action: "list",
      scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
    };
  }
  if (action === "show") {
    return parseShowArgs(argv.slice(2));
  }
  if (action === "test") {
    const provider = argv[2];
    assertRequiredArg(provider, "trailstep providers test requires <provider>.");
    const flags = parseScopeFlags(argv.slice(3));
    return {
      action: "test",
      provider,
      scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
    };
  }
  if (action === "migrate") {
    const flags = parseScopeFlags(argv.slice(2));
    return {
      action: "migrate",
      scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
    };
  }
  if (action === "remove") {
    const provider = argv[2];
    assertRequiredArg(provider, "trailstep providers remove requires <provider>.");
    const flags = parseScopeFlags(argv.slice(3));
    return {
      action: "remove",
      provider,
      scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
    };
  }
  if (action === undefined || action === "--scope" || !isProviderSubcommand(action)) {
    return parseShowArgs(argv.slice(1));
  }

  throw new CliUsageError(
    "trailstep providers requires inspect, add, list, show, test, migrate, remove, or no subcommand for provider details.",
  );
}

function parseShowArgs(
  argv: readonly string[],
): Extract<ProviderCommandArgs, { readonly action: "show" }> {
  const provider = argv[0]?.startsWith("--") ? undefined : argv[0];
  const flags = parseScopeFlags(provider === undefined ? argv : argv.slice(1));
  return {
    action: "show",
    ...(provider === undefined ? {} : { provider }),
    scope: parseOptionalTrailStepScope(flags.scope, { commandLabel: "trailstep providers" }),
  };
}

function isProviderSubcommand(value: string): boolean {
  return ["inspect", "add", "list", "show", "test", "migrate", "remove"].includes(value);
}

function parseScopeFlags(argv: readonly string[]): Record<string, string | undefined> {
  return parseCommandFlags(argv, {
    commandLabel: "trailstep providers",
    valueFlags: COMMAND_FLAG_SPECS.providers.valueFlags,
    allowEmptyValue: true,
  });
}

function assertRequiredArg(value: string | undefined, message: string): asserts value is string {
  if (value === undefined || value.trim().length === 0 || value.startsWith("--")) {
    throw new CliUsageError(message);
  }
}

function assertNoExtraArgs(argv: readonly string[], command: string): void {
  if (argv.length > 0) {
    throw new CliUsageError(`Unknown option for ${command}: ${argv[0] ?? ""}`);
  }
}
