import { basename } from "node:path";

import {
  atomicWriteJson,
  clearCancellationMarker,
  readInteractiveSessionProtocol,
  requestCancellation,
} from "@trailstep/core";

import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { runDirectoryFor } from "../../../project/scope/scope.js";
import { CliInputError } from "../../input/input.js";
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
  const resolvedRun = await runDirectoryFor(runNameOrRunDir, context);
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

  const outcome = await requestCancellation(resolvedRun.runDir, args.reason);
  if (outcome.status === "terminal") {
    context.io.writeLine(`Run already ${outcome.terminal}: ${displayName}`);
    return 0;
  }
  if (outcome.status === "already-cancelled") {
    context.io.writeLine(`Run already cancelled: ${displayName}`);
    return 0;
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
  await atomicWriteJson(interactiveFile, {
    ...protocol,
    status: "cancelled",
    ...(args.reason === undefined ? {} : { reason: args.reason }),
  });
  context.io.writeLine("Interactive session cancelled.");
  return 0;
}

async function loadActiveInteractiveSession(
  interactiveFile: string,
): Promise<Record<string, unknown>> {
  const read = await readInteractiveSessionProtocol(interactiveFile);
  if (read.status === "invalid") {
    throw new CliInputError(read.message);
  }

  if (read.protocol.status !== "active") {
    throw new CliInputError("Active interactive session is not active.");
  }

  return read.protocol;
}
