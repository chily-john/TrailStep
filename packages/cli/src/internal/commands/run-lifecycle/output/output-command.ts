import {
  type Event,
  findLifecycleTerminalEvent,
  isPlainObject,
  selectCurrentLifecycleCycle,
} from "@trailstep/core";
import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import {
  findLatestPendingWait,
  readEventsForRun,
  resolveRunDirectory,
} from "../../wait-run/wait-run.js";

interface OutputCommandArgs {
  readonly runNameOrRunDir: string;
  readonly json: boolean;
  readonly message: boolean;
  readonly field?: string;
}

export const outputCommand: CliCommand<OutputCommandArgs> = {
  name: "output",
  parseArgs(argv) {
    if (argv.length < 2 || argv[0] !== "output") {
      throw new CliUsageError(
        "Usage: trailstep output <runNameOrRunDir> [--json] [--field <path>] [--message]",
      );
    }

    const runNameOrRunDir = argv[1];
    let json = false;
    let message = false;
    let field: string | undefined;

    for (let index = 2; index < argv.length; index += 1) {
      const option = argv[index];
      if (option === "--json") {
        json = true;
        continue;
      }

      if (option === "--field") {
        const value = argv[index + 1];
        if (!value) {
          throw new CliUsageError("Missing value for --field.");
        }
        field = value;
        index += 1;
        continue;
      }

      if (option === "--message") {
        message = true;
        continue;
      }

      throw new CliUsageError(`Unknown option: ${option ?? ""}`);
    }

    return {
      runNameOrRunDir: runNameOrRunDir as string,
      json,
      message,
      ...(field ? { field } : {}),
    };
  },
  async run(args: OutputCommandArgs, context: CliCommandContext): Promise<number> {
    const resolved = await resolveRunDirectory(args.runNameOrRunDir, context, {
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
        context.io.writeError(`No final workflow message found for ${resolved.displayName}.`);
        return 1;
      }
      context.io.writeLine(formatOutputValue(message, args.json));
      return 0;
    }

    const completed = findFinalOutputEvent(cycleEvents);

    if (!completed) {
      context.io.writeError(
        `No final workflow output found for ${resolved.displayName}; run status is ${describeRunStatus(cycleEvents)}.`,
      );
      return 1;
    }

    let value: unknown = completed.payload.output;
    if (args.field !== undefined) {
      const fieldValue = readField(value, args.field);
      if (!fieldValue.found) {
        context.io.writeError(`Final workflow output has no field: ${args.field}.`);
        return 1;
      }
      value = fieldValue.value;
    }

    context.io.writeLine(formatOutputValue(value, args.json || args.field === undefined));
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
