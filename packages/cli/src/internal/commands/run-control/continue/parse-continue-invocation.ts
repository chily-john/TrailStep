import { CliUsageError } from "../../../command-contract/command-contract.js";
import type { ContinueCommandArgs } from "./continue-command.types.js";

export function parseContinueInvocation(argv: readonly string[]): ContinueCommandArgs {
  if (argv[0] !== "continue") {
    throw new CliUsageError("Expected continue command.");
  }

  const [, ...rawArgs] = argv;
  const { args, humanTurns } = extractHumanTurns(rawArgs);
  const withHumanTurns = humanTurns === undefined ? {} : { humanTurns };

  if (args.length === 0) {
    return { mode: "select", ...withHumanTurns };
  }

  const modes = ["--interactive-file", "--session-file", "--json-file", "--json"].filter((flag) =>
    args.includes(flag),
  );
  if (modes.length === 0 && args.length === 1) {
    const value = args[0];
    if (value && !value.startsWith("--")) {
      if (humanTurns !== undefined) {
        throw new CliUsageError(
          "--human-turns is only valid when continuing an interactive session, not a workflow run.",
        );
      }
      return { mode: "run", runNameOrRunDir: value };
    }
  }
  if (modes.length !== 1) {
    throw new CliUsageError(
      "Expected trailstep continue <runNameOrRunDir> or exactly one interactive continue mode: --interactive-file <path>, --session-file <path>, --json-file <path>, or --json '<json>'.",
    );
  }

  if (args.length !== 2) {
    throw new CliUsageError(`${modes[0]} requires exactly one value.`);
  }

  const [flag, value] = args;
  if (flag !== modes[0] || !value) {
    throw new CliUsageError(`${modes[0]} requires exactly one value.`);
  }

  if (flag === "--interactive-file") {
    return { mode: "interactive-file", path: value, ...withHumanTurns };
  }

  if (flag === "--session-file") {
    return { mode: "session-file", path: value, ...withHumanTurns };
  }

  if (flag === "--json-file") {
    return { mode: "json-file", path: value, ...withHumanTurns };
  }

  return { mode: "json", json: value, ...withHumanTurns };
}

function extractHumanTurns(args: readonly string[]): {
  readonly args: readonly string[];
  readonly humanTurns?: number;
} {
  const flagIndex = args.indexOf("--human-turns");
  if (flagIndex === -1) {
    return { args };
  }

  if (args.indexOf("--human-turns", flagIndex + 1) !== -1) {
    throw new CliUsageError("--human-turns may be supplied only once.");
  }

  const value = args[flagIndex + 1];
  if (value === undefined) {
    throw new CliUsageError("--human-turns requires a non-negative integer value.");
  }

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CliUsageError("--human-turns requires a non-negative integer value.");
  }

  return {
    args: [...args.slice(0, flagIndex), ...args.slice(flagIndex + 2)],
    humanTurns: Number(value),
  };
}
