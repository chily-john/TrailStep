import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

import {
  appendEvent,
  type CancellationMarker,
  cancellationPayload,
  clearCancellationMarker,
  createEvent,
  type Event,
  findLifecycleTerminalEvent,
  isPlainObject,
  listPendingWaits,
  readCancellationMarker,
  readEventBranchId,
  selectCurrentLifecycleCycle,
  writeCancellationMarker,
} from "@trailstep/core";

import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliInputError } from "../../run-lifecycle/run/load-run-input.js";
import { readEventsForRun, resolveRunDirectory } from "../../wait-run/wait-run.js";
import type { CancelCommandArgs } from "./cancel-command.types.js";
import { parseCancelInvocation } from "./parse-cancel-invocation.js";

export const cancelCommand: CliCommand<CancelCommandArgs> = {
  name: "cancel",
  parseArgs: parseCancelInvocation,
  async run(args, context) {
    if (args.runNameOrRunDir !== undefined) {
      return await cancelWorkflowRun(args.runNameOrRunDir, args, context);
    }

    return await cancelInteractiveSession(args, context);
  },
};

async function cancelWorkflowRun(
  runNameOrRunDir: string,
  args: CancelCommandArgs,
  context: CliCommandContext,
): Promise<number> {
  const resolvedRun = await resolveRunDirectory(runNameOrRunDir, context);
  const displayName = basename(resolvedRun.runDir);

  if (args.clear) {
    const cleared = await clearCancellationMarker(resolvedRun.runDir);
    context.io.writeLine(
      cleared
        ? `Cleared pending cancellation: ${displayName}`
        : `No pending cancellation to clear: ${displayName}`,
    );
    return 0;
  }

  const events = await readEventsForRun(resolvedRun.runDir);
  const cycleEvents = selectCurrentLifecycleCycle(events);
  const terminalStatus = findLifecycleTerminalEvent(cycleEvents)?.state;

  // The run's real terminal status comes from the event trail, never from the
  // marker: the marker is a PENDING REQUEST, so a stale marker left behind by
  // an already honoured cancellation must not turn an already cancelled run
  // back into a "cancellation requested" report.
  if (terminalStatus === "completed") {
    context.io.writeLine(`Run already completed: ${displayName}`);
    return 0;
  }

  if (terminalStatus === "failed") {
    context.io.writeLine(`Run already failed: ${displayName}`);
    return 0;
  }

  if (terminalStatus === "cancelled") {
    context.io.writeLine(`Run already cancelled: ${displayName}`);
    return 0;
  }

  const existingMarker = await readCancellationMarker(resolvedRun.runDir);
  if (existingMarker !== undefined) {
    // A cancellation was requested but never reached its terminal event
    // (legacy or interrupted cancel). Complete the terminal transition so the
    // run does not stay stuck in workflow.cancelRequested, without restarting
    // the cancellation.
    if (!cycleEvents.some((event) => event.type === "workflow.cancelRequested")) {
      await appendCancellationEvent({
        runDir: resolvedRun.runDir,
        events,
        marker: existingMarker,
        type: "workflow.cancelRequested",
      });
    }
    if (!cycleEvents.some((event) => event.type === "workflow.cancelled")) {
      await appendCancellationEvent({
        runDir: resolvedRun.runDir,
        events,
        marker: existingMarker,
        type: "workflow.cancelled",
      });
    }
    context.io.writeLine(`Run already cancelled: ${displayName}`);
    return 0;
  }

  const { marker } = await writeCancellationMarker({
    runDir: resolvedRun.runDir,
    ...(args.reason === undefined ? {} : { reason: args.reason }),
    source: "cli",
  });
  if (!cycleEvents.some((event) => event.type === "workflow.cancelRequested")) {
    await appendCancellationEvent({
      runDir: resolvedRun.runDir,
      events,
      marker,
      type: "workflow.cancelRequested",
    });
  }

  // A run-level cancellation terminates every wait that is still pending.
  // Each synthetic step.cancelled carries the wait's own recorded branch
  // identity when it has one, so a parallel branch wait is never left
  // answerable and a cancellation is never attributed to a guessed branch.
  const cancelledStepBranches = new Set<string>();
  for (const pendingWait of listPendingWaits(cycleEvents)) {
    if (pendingWait.stepId === undefined) {
      continue;
    }
    const branchId = readEventBranchId(pendingWait);
    const cancellationKey = `${pendingWait.stepId}\u0000${branchId ?? "root"}`;
    if (cancelledStepBranches.has(cancellationKey)) {
      continue;
    }
    cancelledStepBranches.add(cancellationKey);
    await appendCancellationEvent({
      runDir: resolvedRun.runDir,
      events,
      marker,
      type: "step.cancelled",
      stepId: pendingWait.stepId,
      ...(branchId === undefined ? {} : { branchId }),
    });
  }
  // The terminal event is unconditional so a run without a pending wait can
  // never be left permanently in workflow.cancelRequested.
  if (!cycleEvents.some((event) => event.type === "workflow.cancelled")) {
    await appendCancellationEvent({
      runDir: resolvedRun.runDir,
      events,
      marker,
      type: "workflow.cancelled",
    });
  }

  context.io.writeLine(`Cancellation requested: ${displayName}`);
  return 0;
}

async function cancelInteractiveSession(
  args: CancelCommandArgs,
  context: CliCommandContext,
): Promise<number> {
  const interactiveFile = context.env?.TRAILSTEP_INTERACTIVE_FILE;
  if (!interactiveFile) {
    throw new CliInputError(
      "TRAILSTEP_INTERACTIVE_FILE is required to cancel an active interactive TrailStep session.",
    );
  }

  const protocol = await loadActiveInteractiveSession(interactiveFile);
  await safeWriteJson(interactiveFile, {
    ...protocol,
    status: "cancelled",
    ...(args.reason === undefined ? {} : { reason: args.reason }),
  });
  context.io.writeLine("Interactive session cancelled.");
  return 0;
}

async function appendCancellationEvent(options: {
  readonly runDir: string;
  readonly events: readonly Event[];
  readonly marker: CancellationMarker;
  readonly type: "workflow.cancelRequested" | "workflow.cancelled" | "step.cancelled";
  readonly stepId?: string;
  readonly branchId?: string;
}): Promise<void> {
  const anchor = options.events.at(-1);
  const workflowId =
    anchor?.workflowId ?? options.events.find((event) => event.workflowId)?.workflowId ?? "";
  const runId =
    anchor?.runId ?? options.events.find((event) => event.runId)?.runId ?? basename(options.runDir);

  await appendEvent(
    options.runDir,
    createEvent({
      runId,
      workflowId,
      ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
      type: options.type,
      payload: {
        ...cancellationPayload(options.marker),
        ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      },
    }),
  );
}

async function loadActiveInteractiveSession(
  interactiveFile: string,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(interactiveFile, "utf8"));
  } catch (error) {
    throw new CliInputError(`Unable to read active interactive session: ${interactiveFile}`, {
      cause: error,
    });
  }

  if (!isPlainObject(parsed)) {
    throw new CliInputError("Active interactive session file must contain a JSON object.");
  }

  if (parsed.status !== "active") {
    throw new CliInputError("Active interactive session is not active.");
  }

  return parsed;
}

async function safeWriteJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tempPath, path);
}
