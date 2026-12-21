import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  CONTINUE_MODE_VALUE_FLAGS,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import type { ContinueCommandArgs } from "./continue-command.types.js";

const MODE_FLAGS = CONTINUE_MODE_VALUE_FLAGS;

export function parseContinueInvocation(argv: readonly string[]): ContinueCommandArgs {
  if (argv[0] !== "continue") {
    throw new CliUsageError("Expected continue command.");
  }

  const rawArgs = argv.slice(1);
  const humanTurnsCount = rawArgs.filter((arg) => arg === "--human-turns").length;
  if (humanTurnsCount > 1) {
    throw new CliUsageError("--human-turns may be supplied only once.");
  }
  for (const modeFlag of MODE_FLAGS) {
    if (rawArgs.filter((arg) => arg === modeFlag).length > 1) {
      throw new CliUsageError(`${modeFlag} requires exactly one value.`);
    }
  }

  const positionals: string[] = [];
  const flags = parseCommandFlags(rawArgs, {
    commandLabel: "trailstep continue",
    booleanFlags: COMMAND_FLAG_SPECS.continue.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.continue.valueFlags,
    rejectOptionLikeValueFlags: MODE_FLAGS,
    positionals,
    formatMissingValue: (option) =>
      option === "--human-turns"
        ? "--human-turns requires a non-negative integer value."
        : `${option} requires exactly one value.`,
  });

  const humanTurns = parseHumanTurns(flags["human-turns"]);
  const withHumanTurns = humanTurns === undefined ? {} : { humanTurns };
  const modes = MODE_FLAGS.filter((flag) => flags[flag.slice(2)] !== undefined);
  const machineJson = flags["machine-json"] === "true";
  const background = flags.background === "true";

  if (positionals.length === 0 && modes.length === 0) {
    if (machineJson || background) {
      throw new CliUsageError("--background and --machine-json require a workflow run target.");
    }
    return { mode: "select", ...withHumanTurns };
  }

  if (modes.length === 0 && positionals.length === 1) {
    const value = positionals[0];
    if (value && !value.startsWith("--")) {
      if (humanTurns !== undefined) {
        throw new CliUsageError(
          "--human-turns is only valid when continuing an interactive session, not a workflow run.",
        );
      }
      return {
        mode: "run",
        runNameOrRunDir: value,
        ...(background ? { background: true } : {}),
        ...(machineJson ? { machineJson: true } : {}),
      };
    }
  }

  if (machineJson || background) {
    throw new CliUsageError(
      "--background and --machine-json apply only to trailstep continue <runNameOrRunDir>.",
    );
  }

  if (modes.length !== 1) {
    throw new CliUsageError(
      "Expected trailstep continue <runNameOrRunDir> or exactly one interactive continue mode: --interactive-file <path>, --session-file <path>, --json-file <path>, or --json '<json>'.",
    );
  }

  const modeFlag = modes[0];
  if (modeFlag === undefined) {
    throw new CliUsageError(
      "Expected trailstep continue <runNameOrRunDir> or exactly one interactive continue mode.",
    );
  }

  if (positionals.length !== 0) {
    throw new CliUsageError(`${modeFlag} requires exactly one value.`);
  }

  const value = flags[modeFlag.slice(2)];
  if (!value) {
    throw new CliUsageError(`${modeFlag} requires exactly one value.`);
  }

  if (modeFlag === "--interactive-file") {
    return { mode: "interactive-file", path: value, ...withHumanTurns };
  }

  if (modeFlag === "--session-file") {
    return { mode: "session-file", path: value, ...withHumanTurns };
  }

  if (modeFlag === "--json-file") {
    return { mode: "json-file", path: value, ...withHumanTurns };
  }

  return { mode: "json", json: value, ...withHumanTurns };
}

function parseHumanTurns(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CliUsageError("--human-turns requires a non-negative integer value.");
  }

  return Number(value);
}
