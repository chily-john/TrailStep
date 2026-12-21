import {
  type authoring,
  findLifecycleTerminalEvent,
  isPlainObject,
  selectCurrentLifecycleCycle,
} from "@trailstep/core";
import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { runDirectoryFor } from "../../../project/scope/scope.js";
import { findLatestPendingWait, readEventsForRun } from "../../observe/observe.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

interface OutputCommandArgs {
  readonly runNameOrRunDir: string;
  readonly json: boolean;
  readonly message: boolean;
  readonly field?: string;
}

export const outputCommand: CliCommand<OutputCommandArgs> = {
  name: "output",
  parseArgs(argv) {
    if (argv[0] !== "output") {
      throw new CliUsageError(
        "Usage: trailstep output <runNameOrRunDir> [--json] [--field <path>] [--message]",
      );
    }

    const positionals: string[] = [];
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep output",
      booleanFlags: COMMAND_FLAG_SPECS.output.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.output.valueFlags,
      positionals,
    });
    if (positionals.length !== 1) {
      throw new CliUsageError(
        "Usage: trailstep output <runNameOrRunDir> [--json] [--field <path>] [--message]",
      );
    }

    const field = flags.field;
    return {
      runNameOrRunDir: positionals[0] as string,
      json: flags.json === "true",
      message: flags.message === "true",
      ...(field ? { field } : {}),
    };
  },
  async run(args: OutputCommandArgs, context: CliCommandContext): Promise<number> {
    const resolved = await runDirectoryFor(args.runNameOrRunDir, context, {
      access: "inspect",
    });
    const events = await readEventsForRun(resolved.runDir);
    // A reopened run can carry several lifecycle cycles. Output, message and
    // status describe only the current cycle: an earlier cycle's completion,
    // failure or pending wait must not leak into the reopened run's answer.
    const cycleEvents = selectCurrentLifecycleCycle(events);
    if (args.message) {
      const terminal = findLifecycleTerminalEvent(cycleEvents);
      const message = terminal?.event.payload.message;
      if (typeof message !== "string") {
        throw new CliCommandError(
          "message_not_found",
          `No final workflow message found for ${resolved.displayName}.`,
        );
      }
      if (args.json) {
        return emitMachineSuccess(context.io, message);
      }
      context.io.writeLine(formatOutputValue(message, false));
      return 0;
    }

    const completed = findFinalOutputEvent(cycleEvents);

    if (!completed) {
      throw new CliCommandError(
        "output_not_found",
        `No final workflow output found for ${resolved.displayName}; run status is ${describeRunStatus(cycleEvents)}.`,
      );
    }

    let value: unknown = completed.payload.output;
    if (args.field !== undefined) {
      const fieldValue = readField(value, args.field);
      if (!fieldValue.found) {
        throw new CliCommandError(
          "output_field_not_found",
          `Final workflow output has no field: ${args.field}.`,
        );
      }
      value = fieldValue.value;
    }

    if (args.json) {
      return emitMachineSuccess(context.io, value);
    }
    context.io.writeLine(formatOutputValue(value, args.field === undefined));
    return 0;
  },
};

function findFinalOutputEvent(events: readonly Event[]): Event | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "workflow.completed" && "output" in event.payload) {
      return event;
    }
  }
  return undefined;
}

function describeRunStatus(cycleEvents: readonly Event[]): string {
  const terminal = findLifecycleTerminalEvent(cycleEvents);
  if (terminal !== undefined) {
    return terminal.state;
  }
  if (findLatestPendingWait(cycleEvents)) {
    return "waiting";
  }
  return "not completed";
}

function readField(
  value: unknown,
  path: string,
): { readonly found: true; readonly value: unknown } | { readonly found: false } {
  let current = value;
  for (const segment of path.split(".")) {
    if (!isPlainObject(current) || !(segment in current)) {
      return { found: false };
    }
    current = current[segment];
  }
  return { found: true, value: current };
}

function formatOutputValue(value: unknown, json: boolean): string {
  if (json) {
    return JSON.stringify(value, null, 2);
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
}
