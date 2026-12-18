import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type authoring,
  classifyRunState,
  isPidAlive,
  type RunStateClassification,
  readRunEventsSince,
  readRunLock,
  toPublicWatchRunState,
} from "@trailstep/core";
import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import {
  CliUsageError,
  type ParsedCommandFlag,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { projectScope, runDirectoryFor } from "../../../project/scope/scope.js";
import { CliInputError } from "../../input/input.js";
import { createTerminalEventLogger } from "../../observe/observe.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

interface WatchCommandArgs {
  readonly runNameOrRunDir: string;
  readonly outputMode: "human" | "json" | "jsonl";
  readonly follow: boolean;
  readonly since: "beginning";
}

const watchPollIntervalMs = 50;
const watchCrashedExitCode = 2;
const watchUnknownExitCode = 3;

export const watchCommand: CliCommand<WatchCommandArgs> = {
  name: "watch",
  parseArgs(argv) {
    if (argv[0] !== "watch") {
      throw new CliUsageError(
        "Usage: trailstep watch <runNameOrRunDir> [--json | --jsonl] [--since beginning] [--follow | --no-follow]",
      );
    }

    const positionals: string[] = [];
    const occurrences: ParsedCommandFlag[] = [];
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep watch",
      booleanFlags: ["--json", "--jsonl", "--follow", "--no-follow"],
      valueFlags: ["--since"],
      positionals,
      occurrences,
    });
    if (positionals.length !== 1) {
      throw new CliUsageError(
        "Usage: trailstep watch <runNameOrRunDir> [--json | --jsonl] [--since beginning] [--follow | --no-follow]",
      );
    }

    if (flags.json === "true" && flags.jsonl === "true") {
      throw new CliUsageError("Use only one of --json or --jsonl.");
    }
    const outputMode: WatchCommandArgs["outputMode"] =
      flags.json === "true" ? "json" : flags.jsonl === "true" ? "jsonl" : "human";
    const since = flags.since;
    if (since !== undefined && since !== "beginning") {
      throw new CliUsageError("Unsupported --since value. Supported values: beginning.");
    }
    const lastFollow = occurrences
      .filter((occurrence) => occurrence.flag === "follow" || occurrence.flag === "no-follow")
      .at(-1);
    const follow = lastFollow?.flag !== "no-follow";

    return {
      runNameOrRunDir: positionals[0] as string,
      outputMode,
      follow,
      since: "beginning",
    };
  },
  async run(args, context) {
    // Resolve the scope once so watch uses the same project/runs root as every other command.
    await projectScope(context);
    const resolved = await runDirectoryFor(args.runNameOrRunDir, context, {
      access: "inspect",
    });
    const eventsFile = join(resolved.runDir, "events.jsonl");

    try {
      // A published run has a track before it has an events file; only a
      // missing run directory is a lookup failure.
      await access(resolved.runDir, constants.F_OK);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        context.io.writeError(
          `Run not found or unreadable: ${args.runNameOrRunDir} (${eventsFile})`,
        );
        return 1;
      }
      throw error;
    }

    const writeEvent = createWatchEventWriter(args.outputMode, context);
    // The shared classifier folds state from the trail plus the run lock, so
    // liveness changes stay observable every poll. Everything else reads the
    // trail incrementally from the last byte cursor; classification is reused
    // while neither the trail nor the run lock nor its owner's liveness changed,
    // so idle polls stay O(1) instead of rescanning the accumulated trail every
    // 50 ms.
    const observedEvents: Event[] = [];
    const writeJsonSnapshot = (classification: RunStateClassification): void => {
      if (args.outputMode !== "json") {
        return;
      }
      context.io.writeLine(
        JSON.stringify({
          runId: args.runNameOrRunDir,
          runDir: resolved.runDir,
          state: toPublicWatchRunState(classification),
          events: observedEvents,
        }),
      );
    };
    let offset = 0;
    let lastClassification: RunStateClassification | undefined;
    let lastClassificationKey: string | undefined;

    while (true) {
      const readState = await readRunEventsSinceOrEmpty(
        resolved.runDir,
        eventsFile,
        offset,
        args.runNameOrRunDir,
        (message) => context.io.writeError(message),
      );
      offset = readState.offset;
      const events = readState.entries.map((entry) => entry.event);
      observedEvents.push(...events);

      if (args.outputMode !== "json") {
        for (const event of events) {
          writeEvent(event);
        }
      }

      const lock = await readRunLock(resolved.runDir);
      // A stale lock file keeps the same pid/startedAt/nonce after its owner
      // dies, so pid liveness must be part of the cache key or live->dead never
      // reclassifies and watch hangs instead of settling as crashed.
      const lockSignature =
        lock === undefined
          ? "none"
          : `${lock.pid}:${lock.startedAt}:${lock.nonce}:${isPidAlive(lock.pid) ? "live" : "dead"}`;
      const classificationKey = `${offset}:${observedEvents.length}:${lockSignature}`;
      let classification = lastClassification;
      if (classification === undefined || lastClassificationKey !== classificationKey) {
        classification = await classifyRunState({
          runDir: resolved.runDir,
          events: observedEvents,
          lock: lock ?? null,
        });
        lastClassification = classification;
        lastClassificationKey = classificationKey;
      }

      const stop = describeWatchStop(classification);
      if (stop !== undefined) {
        writeJsonSnapshot(classification);
        if (stop.message !== undefined) {
          // Stop reasons go to stderr so stdout stays machine-readable.
          context.io.writeError(stop.message);
        }
        return stop.exitCode;
      }

      if (!args.follow) {
        writeJsonSnapshot(classification);
        return 0;
      }

      await sleep(watchPollIntervalMs);
    }
  },
};

function createWatchEventWriter(
  outputMode: WatchCommandArgs["outputMode"],
  context: CliCommandContext,
): (event: Event) => void {
  if (outputMode === "jsonl") {
    return (event) => context.io.writeLine(JSON.stringify(event));
  }

  return createTerminalEventLogger(context.io);
}

/**
 * Stop where MCP watch stops, and tell the operator why.
 *
 * A plain terminal event and a pending wait are normal stops and stay silent:
 * the event stream and the existing waiting line already said what happened.
 * A waiting track with no pending wait is not a crash, but it is not
 * self-explanatory either, so it gets a line and exit 0. Canonical `stale` and
 * `unknown` are the abnormal cases: they stop with distinct non-zero codes so
 * an operator can tell a crashed run from a finished one. A cancellation
 * request without a terminal event is not terminal; with no live owner it
 * classifies as unknown, so it exits 3 with the joined reason that names both
 * the unknown state and the pending cancellation.
 */
function describeWatchStop(
  classification: RunStateClassification,
): { readonly exitCode: number; readonly message?: string } | undefined {
  const state = toPublicWatchRunState(classification);
  if (state === "started" || state === "in-progress") {
    return undefined;
  }

  if (state === "terminal") {
    return { exitCode: 0 };
  }

  if (state === "waiting") {
    if (classification.pendingWaits.length > 0) {
      return { exitCode: 0 };
    }
    return {
      exitCode: 0,
      message: "Watch stopped: the track reports waiting, but no pending wait exists.",
    };
  }

  const reason = joinedDiagnosticReason(classification);
  if (classification.state === "stale") {
    return {
      exitCode: watchCrashedExitCode,
      message: `Watch stopped: run crashed. ${reason ?? "The run owner is no longer alive."}`,
    };
  }
  return {
    exitCode: watchUnknownExitCode,
    message: `Watch stopped: run state is unknown. ${reason ?? "No live lock or usable track evidence exists."}`,
  };
}

/** Join every diagnostic message so the state reason and a pending cancellation stay visible. */
function joinedDiagnosticReason(classification: RunStateClassification): string | undefined {
  const messages = classification.diagnostics
    .map((diagnostic) => diagnostic.message)
    .filter((message): message is string => message !== undefined && message.length > 0);
  return messages.length === 0 ? undefined : [...new Set(messages)].join(" ");
}

/**
 * Read events since the cursor, treating a not-yet-created trail as empty. A
 * run is published before its first event is appended, so a watch that starts
 * in that window must keep polling instead of failing the invocation. The same
 * `ENOENT` also happens when the run directory is deleted mid-watch; stat the
 * directory so a vanished run fails the invocation instead of polling forever.
 */
async function readRunEventsSinceOrEmpty(
  runDir: string,
  eventsFile: string,
  offset: number,
  displayName: string,
  report: (message: string) => void,
): Promise<Awaited<ReturnType<typeof readRunEventsSince>>> {
  try {
    return await readRunEventsSince(eventsFile, offset, { report });
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw error;
    }

    try {
      await stat(runDir);
    } catch (statError) {
      if (isNodeError(statError) && statError.code === "ENOENT") {
        throw new CliInputError(`Run not found or unreadable: ${displayName} (${eventsFile})`);
      }
      throw statError;
    }

    return { text: "", offset, entries: [] };
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
