import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
} from "../../../../command-contract/command-contract.js";
import type { UpdateCommandArgs, UpdateScope } from "../../../../notices/updates/updates.js";

const [
  UPDATE_ALL_FLAG,
  UPDATE_PROJECT_FLAG,
  UPDATE_WORKFLOWS_FLAG,
  UPDATE_CHECK_FLAG,
  UPDATE_FORCE_FLAG,
  UPDATE_YES_FLAG,
  UPDATE_ASSUME_YES_FLAG,
] = COMMAND_FLAG_SPECS.update.booleanFlags;
const [UPDATE_WORKFLOW_FLAG] = COMMAND_FLAG_SPECS.update.valueFlags;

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

    if (arg === UPDATE_FORCE_FLAG) {
      force = true;
      continue;
    }

    if (arg === UPDATE_CHECK_FLAG) {
      check = true;
      continue;
    }

    if (arg === UPDATE_YES_FLAG || arg === UPDATE_ASSUME_YES_FLAG) {
      assumeYes = true;
      continue;
    }

    if (arg === UPDATE_ALL_FLAG) {
      scope = setScope(scope, hasExplicitScope, { kind: "all" });
      hasExplicitScope = true;
      continue;
    }

    if (arg === UPDATE_PROJECT_FLAG) {
      scope = setScope(scope, hasExplicitScope, { kind: "project" });
      hasExplicitScope = true;
      continue;
    }

    if (arg === UPDATE_WORKFLOWS_FLAG) {
      scope = setScope(scope, hasExplicitScope, { kind: "workflows" });
      hasExplicitScope = true;
      continue;
    }

    if (arg.startsWith(`${UPDATE_WORKFLOW_FLAG}=`)) {
      const name = arg.slice(`${UPDATE_WORKFLOW_FLAG}=`.length);
      if (!name) {
        throw new CliUsageError(`Expected workflow name after ${UPDATE_WORKFLOW_FLAG}.`);
      }
      scope = setScope(scope, hasExplicitScope, { kind: "workflow", name });
      hasExplicitScope = true;
      continue;
    }

    if (arg === UPDATE_WORKFLOW_FLAG) {
      const name = argv[index + 1];
      if (!name || name.startsWith("--")) {
        throw new CliUsageError(`Expected workflow name after ${UPDATE_WORKFLOW_FLAG}.`);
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
