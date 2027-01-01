import { setTimeout as sleep } from "node:timers/promises";

import {
  type CliCommand,
  type CliCommandContext,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { type ProjectWorkspace, projectWorkspace } from "../../../project/scope/scope.js";
import { buildFleetSnapshot, formatFleetHuman } from "./ps-fleet.js";

const defaultIntervalMs = 1_000;

export interface PsCommandArgs {
  readonly json: boolean;
  readonly all: boolean;
  readonly watch: boolean;
  readonly intervalMs: number;
}

export const psCommand: CliCommand<PsCommandArgs> = {
  name: "ps",
  parseArgs(argv) {
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep ps",
      booleanFlags: COMMAND_FLAG_SPECS.ps.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.ps.valueFlags,
    });
    const json = flags.json === "true";
    const watch = flags.watch === "true";
    if (json && watch) {
      throw new CliUsageError("Use --json without --watch; --json prints one snapshot.");
    }
    return {
      json,
      all: flags.all === "true",
      watch,
      intervalMs: parseIntervalMs(flags["interval-ms"]),
    };
  },
  async run(args, context) {
    const workspace = await projectWorkspace(context);
    if (args.json) {
      const snapshot = await buildFleetSnapshot({
        workspace,
        context,
        includeTerminal: args.all,
      });
      return emitMachineSuccess(context.io, snapshot);
    }

    if (!args.watch) {
      const snapshot = await buildFleetSnapshot({
        workspace,
        context,
        includeTerminal: args.all,
      });
      context.io.writeLine(formatFleetHuman(snapshot));
      return 0;
    }

    return await runWatchView(args, context, workspace);
  },
};

function parseIntervalMs(raw: string | undefined): number {
  if (raw === undefined) {
    return defaultIntervalMs;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new CliUsageError("--interval-ms must be a positive integer.");
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliUsageError("--interval-ms must be a positive integer.");
  }
  return parsed;
}

async function runWatchView(
  args: PsCommandArgs,
  context: CliCommandContext,
  workspace: ProjectWorkspace,
): Promise<number> {
  const signal = context.signal;
  const clearScreen = context.io.isTTY === true;
  let firstFrame = true;
  for (;;) {
    if (isSignalAborted(signal)) {
      return 0;
    }
    const snapshot = await buildFleetSnapshot({
      workspace,
      context,
      includeTerminal: args.all,
    });
    if (isSignalAborted(signal)) {
      return 0;
    }
    const frame = formatFleetHuman(snapshot);
    context.io.writeLine(firstFrame || !clearScreen ? frame : `\u001b[2J\u001b[H${frame}`);
    firstFrame = false;
    if (isSignalAborted(signal)) {
      return 0;
    }
    try {
      await sleep(args.intervalMs, undefined, signal === undefined ? undefined : { signal });
    } catch (error) {
      if (isSignalAborted(signal) || isAbortError(error)) {
        return 0;
      }
      throw error;
    }
    if (isSignalAborted(signal)) {
      return 0;
    }
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { readonly name?: unknown }).name === "AbortError"
  );
}
