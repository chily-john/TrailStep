import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import type { RetryCommandArgs, RetryCommandTrackFilter } from "./retry-command.types.js";

const retryUsage =
  "Expected trailstep retry <workflow-ref> <runName> [--failed | --branch <branchId> | --fresh].";

export function parseRetryInvocation(argv: readonly string[]): RetryCommandArgs {
  const unsupportedStepFlag = argv.find((arg) => arg === "--step" || arg.startsWith("--step="));
  if (unsupportedStepFlag) {
    throw new CliUsageError(
      `${unsupportedStepFlag} is not supported; use --failed to retry failed track branches, --branch <branchId> to retry one persisted branch, or omit filters to retry unresolved work. ${retryUsage}`,
    );
  }

  if (argv.length <= 1) {
    return { mode: "interactive" };
  }

  const positionals: string[] = [];
  const flags = parseCommandFlags(argv.slice(1), {
    commandLabel: "trailstep retry",
    booleanFlags: COMMAND_FLAG_SPECS.retry.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.retry.valueFlags,
    equalsValueFlags: COMMAND_FLAG_SPECS.retry.equalsValueFlags,
    rejectOptionLikeValueFlags: COMMAND_FLAG_SPECS.retry.rejectOptionLikeValueFlags,
    positionals,
    formatMissingValue: () => `Expected branch id after --branch. ${retryUsage}`,
  });

  const [workflowId, workflowRunName, ...extra] = positionals;
  if (!workflowId || !workflowRunName || extra.length > 0) {
    throw new CliUsageError(retryUsage);
  }

  const parsed = parseRetryOptions(flags);
  return {
    mode: "explicit",
    workflowId,
    workflowRunName,
    filter: parsed.filter,
    fresh: parsed.fresh,
  };
}

function parseRetryOptions(flags: Record<string, string | undefined>): {
  readonly filter: RetryCommandTrackFilter;
  readonly fresh: boolean;
} {
  const failed = flags.failed === "true";
  const fresh = flags.fresh === "true";
  const branchId = flags.branch;

  if (fresh && (failed || branchId !== undefined)) {
    throw new CliUsageError("--fresh cannot be combined with --failed or --branch.");
  }

  if (failed && branchId !== undefined) {
    throw new CliUsageError(`Cannot combine --failed with --branch. ${retryUsage}`);
  }

  let filter: RetryCommandTrackFilter = { mode: "default" };
  if (failed) {
    filter = { mode: "failed-only" };
  } else if (branchId !== undefined) {
    if (!branchId) {
      throw new CliUsageError(`Expected branch id after --branch. ${retryUsage}`);
    }
    filter = { mode: "branch", branchId };
  }

  return { filter, fresh };
}
