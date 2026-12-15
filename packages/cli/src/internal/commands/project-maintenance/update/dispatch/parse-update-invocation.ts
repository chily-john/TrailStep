import { CliUsageError } from "../../../../command-contract/command-contract.js";
import type { UpdateCommandArgs, UpdateScope } from "../../../../notices/updates/updates.js";

export function parseUpdateInvocation(argv: readonly string[]): UpdateCommandArgs {
  if (argv[0] !== "update") {
    throw new CliUsageError("Expected update command.");
  }

  let scope: UpdateScope = { kind: "global" };
  let hasExplicitScope = false;
  let force = false;
  let assumeYes = false;
  let check = false;

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";

    if (arg === "--force") {
      force = true;
      continue;
    }

    if (arg === "--check") {
      check = true;
      continue;
    }

    if (arg === "--yes" || arg === "--assume-yes") {
      assumeYes = true;
      continue;
    }

    if (arg === "--all") {
      scope = setScope(scope, hasExplicitScope, { kind: "all" });
      hasExplicitScope = true;
      continue;
    }

    if (arg === "--project") {
      scope = setScope(scope, hasExplicitScope, { kind: "project" });
      hasExplicitScope = true;
      continue;
    }

    if (arg === "--workflows") {
      scope = setScope(scope, hasExplicitScope, { kind: "workflows" });
      hasExplicitScope = true;
      continue;
    }

    if (arg.startsWith("--workflow=")) {
      const name = arg.slice("--workflow=".length);
      if (!name) {
        throw new CliUsageError("Expected workflow name after --workflow.");
      }
      scope = setScope(scope, hasExplicitScope, { kind: "workflow", name });
      hasExplicitScope = true;
      continue;
    }

    if (arg === "--workflow") {
      const name = argv[index + 1];
      if (!name || name.startsWith("--")) {
        throw new CliUsageError("Expected workflow name after --workflow.");
      }
      scope = setScope(scope, hasExplicitScope, { kind: "workflow", name });
      hasExplicitScope = true;
      index += 1;
      continue;
    }

    if (arg.startsWith("--")) {
      throw new CliUsageError(`Unknown option: ${arg}`);
    }

    throw new CliUsageError(`Unexpected argument: ${arg}`);
  }

  if (check && scope.kind !== "workflows") {
    throw new CliUsageError("trailstep update --check requires --workflows.");
  }

  return { scope, force, assumeYes, check };
}

function setScope(
  _current: UpdateScope,
  hasExplicitScope: boolean,
  next: UpdateScope,
): UpdateScope {
  if (hasExplicitScope) {
    throw new CliUsageError(
      "Choose only one update scope: --all, --project, --workflows, or --workflow.",
    );
  }

  return next;
}
