import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type authoring,
  classifyRunState,
  isPidAlive,
  persistWatchCursor,
  type RunEventLineEntry,
  type RunLock,
  type RunStateClassification,
  readPersistedWatchCursor,
  readRunLock,
  readWatchRunEventsSince,
  resolveWatchStop,
  toPublicWatchRunState,
  type WatchCrash,
  type WatchStopDecision,
  watchCursorPath,
} from "@trailstep/core";
import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  type ParsedCommandFlag,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { isNodeError } from "../../../project/config/config.js";
import { projectScope, runDirectoryFor } from "../../../project/scope/scope.js";
import { createTerminalEventLogger } from "../../observe/observe.js";
import {
  createCompactWatchHumanTracker,
  formatWatchProgressLine,
  summarizeTrailTransition,
} from "./watch-log.js";
import {
  buildWatchResult,
  type WatchVerbosity,
  type WatchWaitFor,
  watchDefaultMaxWaitMs,
} from "./watch-result.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export interface WatchCommandArgs {
  readonly runNameOrRunDir: string;
  readonly outputMode: "human" | "json" | "jsonl";
  readonly verbosity: WatchVerbosity;
  readonly waitFor: WatchWaitFor;
  readonly maxWaitMs: number;
  readonly follow: boolean;
  readonly sinceBeginning: boolean;
  readonly cursor?: number;
  readonly progressJsonl: boolean;
}

const watchPollIntervalMs = 50;
const watchProgressIntervalMs = 10_000;
const watchStillIntervalMs = 300_000;
const watchCrashedExitCode = 2;
const watchUnknownExitCode = 3;
const watchUsage =
  "Usage: trailstep watch <runNameOrRunDir> [--json | --jsonl] [--verbosity brief|normal|full] [--wait-for attention|terminal] [--max-wait-ms <n>] [--cursor <n>] [--since beginning] [--follow | --no-follow] [--progress-jsonl]";

export const watchCommand: CliCommand<WatchCommandArgs> = {
  name: "watch",
  parseArgs(argv) {
    if (argv[0] !== "watch") {
      throw new CliUsageError(watchUsage);
    }

    const positionals: string[] = [];
    const occurrences: ParsedCommandFlag[] = [];
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep watch",
      booleanFlags: COMMAND_FLAG_SPECS.watch.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.watch.valueFlags,
      positionals,
      occurrences,
    });
    if (positionals.length !== 1) {
      throw new CliUsageError(watchUsage);
    }
    if (flags.json === "true" && flags.jsonl === "true") {
      throw new CliUsageError("Use only one of --json or --jsonl.");
    }

    const outputMode: WatchCommandArgs["outputMode"] =
      flags.json === "true" ? "json" : flags.jsonl === "true" ? "jsonl" : "human";
    const verbosity = parseVerbosity(flags.verbosity, outputMode === "human" ? "normal" : "brief");
    const waitFor = parseWaitFor(flags["wait-for"]);
    const sinceBeginning = flags.since !== undefined;
    if (flags.since !== undefined && flags.since !== "beginning") {
      throw new CliUsageError("Unsupported --since value. Supported values: beginning.");
    }
    const lastFollow = occurrences
      .filter((occurrence) => occurrence.flag === "follow" || occurrence.flag === "no-follow")
      .at(-1);
    const follow = lastFollow?.flag !== "no-follow";
    const explicitMaxWait = parseNonNegativeInteger(flags["max-wait-ms"], "--max-wait-ms");
    const maxWaitMs = follow ? (explicitMaxWait ?? watchDefaultMaxWaitMs) : 0;
    const cursor = parseNonNegativeInteger(flags.cursor, "--cursor");

    return {
      runNameOrRunDir: positionals[0] as string,
      outputMode,
      verbosity,
      waitFor,
      maxWaitMs,
      follow,
      sinceBeginning,
      ...(cursor === undefined ? {} : { cursor }),
      progressJsonl: flags["progress-jsonl"] === "true",
    };
  },
  async run(args, context) {
    const scope = await projectScope(context);
    const resolved = await runDirectoryFor(args.runNameOrRunDir, context, {
      access: "inspect",
    });
    const eventsFile = join(resolved.runDir, "events.jsonl");
    try {
      await access(resolved.runDir, constants.F_OK);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        throw new CliCommandError(
          "run_not_found",
          `Run not found or unreadable: ${args.runNameOrRunDir} (${eventsFile})`,
        );
      }
      throw error;
    }

    const signal = context.signal;
    const startedAt = Date.now();
    const cursorKey = basename(resolved.runDir);
    const cursorFile = watchCursorPath(scope.projectRoot, cursorKey);
    const persistedCursor =
      args.cursor === undefined && !args.sinceBeginning
        ? await readPersistedWatchCursor(cursorFile, cursorKey)
        : undefined;
    const sinceCursor = args.cursor ?? (args.sinceBeginning ? 0 : (persistedCursor ?? 0));
    const deadline = startedAt + args.maxWaitMs;
    const singleShot = args.maxWaitMs === 0;
    const pollIntervalMs = envPositiveInteger(
      context.env,
      "TRAILSTEP_WATCH_POLL_INTERVAL_MS",
      watchPollIntervalMs,
    );
    const progressIntervalMs = envPositiveInteger(
      context.env,
      "TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS",
      watchProgressIntervalMs,
    );
    const stillIntervalMs = envPositiveInteger(
      context.env,
      "TRAILSTEP_WATCH_STILL_INTERVAL_MS",
      watchStillIntervalMs,
    );
    const report =
      args.outputMode === "json"
        ? () => undefined
        : (message: string) => context.io.writeError(message);
    const missingRunError = (): Error =>
      new CliCommandError(
        "run_not_found",
        `Run not found or unreadable: ${args.runNameOrRunDir} (${eventsFile})`,
      );

    const firstSnapshot = await readWatchSnapshot({
      runDir: resolved.runDir,
      eventsFile,
      cursor: 0,
      priorEvents: [],
      report,
      missingRunError,
    });
    let trailOffset = firstSnapshot.offset;
    const observedEvents: Event[] = firstSnapshot.entries.map((entry) => entry.event);
    const consumedEntries: RunEventLineEntry[] = firstSnapshot.entries.filter(
      (entry) => entry.endOffset > sinceCursor,
    );
    let classification = firstSnapshot.classification;
    let snapshotKey = firstSnapshot.key;

    const verboseHumanLogger =
      args.outputMode === "human" && args.verbosity === "full"
        ? createTerminalEventLogger(context.io)
        : undefined;
    const compactHumanTracker =
      args.outputMode === "human" && args.verbosity === "normal"
        ? createCompactWatchHumanTracker(context.io)
        : undefined;
    const outputConsumed = (entries: readonly RunEventLineEntry[]): void => {
      for (const entry of entries) {
        if (args.outputMode === "jsonl") {
          context.io.writeLine(JSON.stringify(entry.event));
        } else if (verboseHumanLogger !== undefined) {
          verboseHumanLogger(entry.event);
        }
      }
    };
    outputConsumed(consumedEntries);

    let lastProgressSignature: string | undefined;
    let lastProgressAt = startedAt;
    const emitProgress = (decision: WatchStopDecision): void => {
      if (!args.progressJsonl) {
        return;
      }
      const transition = summarizeTrailTransition(observedEvents);
      const signature = `${decision.state}|${transition.lastEventType ?? ""}|${transition.step ?? ""}`;
      const now = Date.now();
      if (
        lastProgressSignature !== undefined &&
        signature === lastProgressSignature &&
        now - lastProgressAt < progressIntervalMs
      ) {
        return;
      }
      context.io.writeError(
        formatWatchProgressLine({
          state: decision.state,
          ...(transition.lastEventType === undefined
            ? {}
            : { lastEventType: transition.lastEventType }),
          ...(transition.step === undefined ? {} : { step: transition.step }),
          elapsedMs: now - startedAt,
        }),
      );
      lastProgressSignature = signature;
      lastProgressAt = now;
    };
    const observeHumans = (decision: WatchStopDecision): void => {
      const now = Date.now();
      const transition = summarizeTrailTransition(observedEvents);
      compactHumanTracker?.observe({
        state: decision.state,
        ...(transition.lastEventType === undefined
          ? {}
          : { lastEventType: transition.lastEventType }),
        ...(transition.step === undefined ? {} : { step: transition.step }),
        now,
        startedAt,
        stillIntervalMs,
      });
      emitProgress(decision);
    };

    let decision = resolveWatchStop(classification, { waitFor: args.waitFor });
    observeHumans(decision);

    const finish = async (
      timedOut: boolean,
      outcome: WatchStopDecision,
      finalClassification: RunStateClassification,
      exitCode: number,
      stopMessage: string | undefined,
    ): Promise<number> => {
      if (args.outputMode === "json") {
        const result = await buildWatchResult({
          runNameOrRunDir: args.runNameOrRunDir,
          runDir: resolved.runDir,
          verbosity: args.verbosity,
          classification: finalClassification,
          decision: outcome,
          trailEvents: observedEvents,
          consumedEntries,
          sinceCursor,
          readOffset: trailOffset,
          requestedWaitMs: args.maxWaitMs,
          timedOut,
        });
        await persistWatchCursor(cursorFile, cursorKey, result.cursor);
        emitMachineSuccess(context.io, result);
        return exitCode;
      }
      const cursor = trailOffset >= sinceCursor ? trailOffset : sinceCursor;
      await persistWatchCursor(cursorFile, cursorKey, cursor);
      if (args.outputMode === "human" && args.verbosity !== "full") {
        writeHumanFinal(context, finalClassification, outcome);
      }
      if (stopMessage !== undefined && !args.progressJsonl) {
        context.io.writeError(stopMessage);
      }
      return exitCode;
    };

    while (true) {
      if (decision.shouldStop) {
        const outcome = exitCodeForStop(decision, classification);
        return await finish(false, decision, classification, outcome.exitCode, outcome.message);
      }
      if (singleShot) {
        return await finish(false, decision, classification, 0, undefined);
      }
      if (signal?.aborted === true) {
        return await finish(false, decision, classification, 0, undefined);
      }
      const now = Date.now();
      if (now >= deadline) {
        return await finish(true, decision, classification, 0, undefined);
      }
      try {
        const waitMs = Math.min(pollIntervalMs, Math.max(1, deadline - now));
        if (signal === undefined) {
          await sleep(waitMs);
        } else {
          await sleep(waitMs, undefined, { signal });
        }
      } catch (error) {
        if (isSignalAborted(signal) || isAbortError(error)) {
          return await finish(false, decision, classification, 0, undefined);
        }
        throw error;
      }

      const snapshot = await readWatchSnapshot({
        runDir: resolved.runDir,
        eventsFile,
        cursor: trailOffset,
        priorEvents: observedEvents,
        report,
        missingRunError,
        prior: { key: snapshotKey, classification },
      });
      if (snapshot.entries.length > 0) {
        for (const entry of snapshot.entries) {
          observedEvents.push(entry.event);
          if (entry.endOffset > sinceCursor) {
            consumedEntries.push(entry);
          }
        }
        outputConsumed(snapshot.entries.filter((entry) => entry.endOffset > sinceCursor));
      }
      trailOffset = snapshot.offset;
      classification = snapshot.classification;
      snapshotKey = snapshot.key;
      decision = resolveWatchStop(classification, { waitFor: args.waitFor });
      observeHumans(decision);
    }
  },
};

function writeHumanFinal(
  context: CliCommandContext,
  classification: RunStateClassification,
  decision: WatchStopDecision,
): void {
  const logger = createTerminalEventLogger(context.io);
  if (decision.state === "terminal") {
    if (classification.terminalEvent !== undefined) {
      logger(classification.terminalEvent);
    }
    return;
  }
  if (decision.state === "waiting") {
    if (classification.pendingWaits.length > 0) {
      for (const waitEvent of classification.pendingWaits) {
        logger(waitEvent);
      }
    } else {
      context.io.writeLine("? Waiting");
    }
  }
}

function exitCodeForStop(
  decision: WatchStopDecision,
  classification: RunStateClassification,
): { readonly exitCode: number; readonly message?: string } {
  if (decision.state === "terminal") {
    return { exitCode: 0 };
  }
  if (decision.state === "waiting") {
    if (classification.pendingWaits.length > 0) {
      return { exitCode: 0 };
    }
    return {
      exitCode: 0,
      message: "Watch stopped: the track reports waiting, but no pending wait exists.",
    };
  }
  const reason = decision.crash?.reason;
  const lockDetail = formatCrashLockDetail(decision.crash);
  if (decision.canonicalState === "stale") {
    return {
      exitCode: watchCrashedExitCode,
      message: `Watch stopped: run crashed. ${reason ?? "The run owner is no longer alive."}${lockDetail}`,
    };
  }
  return {
    exitCode: watchUnknownExitCode,
    message: `Watch stopped: run state is unknown. ${reason ?? "No live lock or usable track evidence exists."}${lockDetail}`,
  };
}

function formatCrashLockDetail(crash: WatchCrash | undefined): string {
  if (crash?.ownerPid === undefined) {
    return "";
  }
  const liveness = crash.ownerAlive === true ? "alive" : "not alive";
  return ` (run.lock owner pid ${crash.ownerPid} is ${liveness})`;
}

function classificationKey(offset: number, eventCount: number, lock: RunLock | undefined): string {
  const lockSignature =
    lock === undefined
      ? "none"
      : `${lock.pid}:${lock.startedAt}:${lock.nonce}:${isPidAlive(lock.pid) ? "live" : "dead"}`;
  return `${offset}:${eventCount}:${lockSignature}`;
}

interface WatchSnapshot {
  readonly lock: RunLock | undefined;
  readonly offset: number;
  readonly entries: readonly RunEventLineEntry[];
  readonly classification: RunStateClassification;
  readonly key: string;
}

interface ReadWatchSnapshotOptions {
  readonly runDir: string;
  readonly eventsFile: string;
  readonly cursor: number;
  readonly priorEvents: readonly Event[];
  readonly report: (message: string) => void;
  readonly missingRunError: () => Error;
  readonly prior?: {
    readonly key: string;
    readonly classification: RunStateClassification;
  };
}

/** Bound confirmation resyncs per snapshot so continuous lockless appends cannot spin. */
const maxConfirmRestarts = 2;

function isCrashClassification(classification: RunStateClassification): boolean {
  return toPublicWatchRunState(classification) === "crashed";
}

/**
 * One watch observation sample: read the lock, then the trail after it.
 *
 * A would-be-crashed classification is confirmed by re-reading the lock and
 * then the trail again: a finishing run appends its terminal event before
 * releasing the lock, and an acquiring resume/retry/cancel owner holds the lock
 * before appending its first event. (A fresh run publishes its staged
 * `workflow.started` before acquiring the lock, and an owner that acquires the
 * lock with no subsequent event yet is the pre-existing startup residual.)
 * New trail entries during confirmation restart the sample (bounded); unchanged
 * offsets reuse the prior non-crashed classification so idle polls stay cheap.
 */
async function readWatchSnapshot(options: ReadWatchSnapshotOptions): Promise<WatchSnapshot> {
  const { runDir, eventsFile, cursor, priorEvents, report, missingRunError, prior } = options;
  let offset = cursor;
  const entries: RunEventLineEntry[] = [];
  let confirmRestarts = 0;

  for (;;) {
    const lock = await readRunLock(runDir);
    const read = await readWatchRunEventsSince({
      runDir,
      eventsFile,
      cursor: offset,
      report,
      missingRunError,
    });
    entries.push(...read.entries);
    offset = read.offset;
    const events = [...priorEvents, ...entries.map((entry) => entry.event)];
    const key = classificationKey(offset, events.length, lock);
    const classification =
      prior !== undefined && key === prior.key && !isCrashClassification(prior.classification)
        ? prior.classification
        : await classifyRunState({ runDir, events, lock: lock ?? null });
    if (!isCrashClassification(classification)) {
      return { lock, offset, entries, classification, key };
    }

    const confirmLock = await readRunLock(runDir);
    const confirmRead = await readWatchRunEventsSince({
      runDir,
      eventsFile,
      cursor: offset,
      report,
      missingRunError,
    });
    entries.push(...confirmRead.entries);
    offset = confirmRead.offset;
    if (confirmRead.entries.length > 0 && confirmRestarts < maxConfirmRestarts) {
      confirmRestarts += 1;
      continue;
    }
    const confirmedEvents = [...priorEvents, ...entries.map((entry) => entry.event)];
    const confirmedKey = classificationKey(offset, confirmedEvents.length, confirmLock);
    const confirmed =
      prior !== undefined &&
      confirmedKey === prior.key &&
      !isCrashClassification(prior.classification)
        ? prior.classification
        : await classifyRunState({ runDir, events: confirmedEvents, lock: confirmLock ?? null });
    return {
      lock: confirmLock,
      offset,
      entries,
      classification: confirmed,
      key: confirmedKey,
    };
  }
}

function parseVerbosity(value: string | undefined, fallback: WatchVerbosity): WatchVerbosity {
  if (value === undefined) {
    return fallback;
  }
  if (value === "brief" || value === "normal" || value === "full") {
    return value;
  }
  throw new CliUsageError("Unsupported --verbosity value. Supported values: brief, normal, full.");
}

function parseWaitFor(value: string | undefined): WatchWaitFor {
  if (value === undefined || value === "attention") {
    return "attention";
  }
  if (value === "terminal") {
    return "terminal";
  }
  throw new CliUsageError("Unsupported --wait-for value. Supported values: attention, terminal.");
}

function parseNonNegativeInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!/^\d+$/u.test(value)) {
    throw new CliUsageError(`${flag} must be a non-negative integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new CliUsageError(`${flag} must be a safe non-negative integer.`);
  }
  return parsed;
}

function envPositiveInteger(
  env: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
  fallback: number,
): number {
  const raw = env?.[name];
  if (raw === undefined || !/^\d+$/u.test(raw.trim())) {
    return fallback;
  }
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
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
