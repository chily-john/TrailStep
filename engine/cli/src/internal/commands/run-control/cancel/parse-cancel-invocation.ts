import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import type { CancelCommandArgs } from "./cancel-command.types.js";

const CANCEL_USAGE =
  "Expected: cancel <runNameOrRunDir> [--reason '<text>'], cancel <runNameOrRunDir> --clear, or cancel [--reason '<text>'].";

export function parseCancelInvocation(argv: readonly string[]): CancelCommandArgs {
  if (argv[0] !== "cancel") {
    throw new CliUsageError("Expected cancel command.");
  }

  const positionals: string[] = [];
  const flags = parseCommandFlags(argv.slice(1), {
    commandLabel: "trailstep cancel",
    booleanFlags: COMMAND_FLAG_SPECS.cancel.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.cancel.valueFlags,
    positionals,
    formatMissingValue: () => "Expected a value after --reason.",
  });

  if (positionals.length > 1) {
    throw new CliUsageError(CANCEL_USAGE);
  }

  const runNameOrRunDir = positionals[0];
  const reason = flags.reason;
  const clear = flags.clear === "true";

  if (clear) {
    if (reason !== undefined) {
      throw new CliUsageError(
        "--clear removes a pending cancellation and cannot be combined with --reason.",
      );
    }
    if (runNameOrRunDir === undefined) {
      throw new CliUsageError(
        "cancel --clear requires a run: Expected: cancel <runNameOrRunDir> --clear.",
      );
    }
  }

  return {
    ...(runNameOrRunDir === undefined ? {} : { runNameOrRunDir }),
    ...(reason === undefined ? {} : { reason }),
    ...(clear ? { clear } : {}),
  };
}
