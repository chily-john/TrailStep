import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import type { Schema } from "../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../json/json.js";
import { errorMessage, isPlainObject } from "../../../json/json.js";

/**
 * Read an interactive.json protocol file and enforce path containment.
 *
 * This is the one reader shared by CLI session completion/cancellation and
 * tolerant active-session discovery. It returns the parsed object only when
 * the protocol is a JSON object and every recorded path stays inside its
 * declared step and run directories; readers with stricter field
 * requirements validate them on the returned object.
 */
export async function readInteractiveSessionProtocol(interactiveFile: string): Promise<
  | { readonly status: "ok"; readonly protocol: PlainObject }
  | {
      readonly status: "invalid";
      readonly reason: "unreadable" | "invalid-json" | "not-object" | "unsafe-path";
      readonly message: string;
    }
> {
  let contents: string;
  try {
    contents = await readFile(interactiveFile, "utf8");
  } catch {
    return {
      status: "invalid",
      reason: "unreadable",
      message: `Unable to read active interactive session: ${interactiveFile}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return {
      status: "invalid",
      reason: "invalid-json",
      message: `Unable to read active interactive session: ${interactiveFile}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      status: "invalid",
      reason: "not-object",
      message: "Active interactive session file must contain a JSON object.",
    };
  }

  const containmentError = validateInteractiveSessionContainment(interactiveFile, parsed);
  if (containmentError !== undefined) {
    return { status: "invalid", reason: "unsafe-path", message: containmentError };
  }

  return { status: "ok", protocol: parsed };
}

function validateInteractiveSessionContainment(
  interactiveFile: string,
  protocol: PlainObject,
): string | undefined {
  const protocolInteractiveFile = protocol.interactiveFile;
  if (typeof protocolInteractiveFile === "string" && protocolInteractiveFile.length > 0) {
    if (resolve(interactiveFile) !== resolve(protocolInteractiveFile)) {
      return "Active interactive session path does not match interactiveFile.";
    }
  }

  const stepDir = protocol.stepDir;
  if (typeof stepDir !== "string" || stepDir.length === 0) {
    return undefined;
  }

  for (const field of ["interactiveFile", "outputFile", "sessionDescriptionFile"] as const) {
    const value = protocol[field];
    if (typeof value === "string" && value.length > 0 && !isPathInside(stepDir, value)) {
      return `Active interactive session has unsafe ${field}.`;
    }
  }

  const runDir = protocol.runDir;
  if (typeof runDir === "string" && runDir.length > 0 && !isPathInside(runDir, stepDir)) {
    return "Active interactive session has unsafe stepDir.";
  }

  return undefined;
}

function isPathInside(parent: string, child: string): boolean {
  const normalizedParent = resolve(parent);
  const normalizedChild = resolve(child);
  const relativePath = relative(normalizedParent, normalizedChild);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

export async function waitForInteractiveCompletion(
  interactiveFile: string,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    if (await isInteractiveCompleted(interactiveFile)) {
      return;
    }

    await delay(100, undefined, { signal }).catch(() => undefined);
  }
}

export async function isInteractiveCompleted(interactiveFile: string): Promise<boolean> {
  try {
    const protocol = await readPlainJsonFile(interactiveFile, {
      readCode: "interactive_session_invalid",
      invalidCode: "interactive_session_invalid",
      message: "Interactive session protocol file is invalid.",
    });
    return protocol.status === "completed" || protocol.status === "cancelled";
  } catch {
    // The process-exit path reports authoritative protocol validation errors.
    // The watcher is intentionally best-effort and only needs to notice completion.
    return false;
  }
}

export async function readCompletedInteractiveOutput(options: {
  readonly stepId: string;
  readonly interactiveFile: string;
  readonly outputSchema: Schema;
}): Promise<PlainObject> {
  const protocol = await readPlainJsonFile(options.interactiveFile, {
    readCode: "interactive_session_invalid",
    invalidCode: "interactive_session_invalid",
    message: `Interactive agent step ${options.stepId} has an invalid interactive.json file.`,
  });

  if (protocol.status === "cancelled") {
    throw new TrailStepFailureError({
      code: "interactive_session_cancelled",
      message: `Interactive agent step ${options.stepId} was cancelled.`,
      details: {
        status: protocol.status,
        ...(typeof protocol.reason === "string" ? { reason: protocol.reason } : {}),
      },
    });
  }

  if (protocol.status !== "completed") {
    throw new TrailStepFailureError({
      code: "interactive_session_incomplete",
      message: `Interactive agent step ${options.stepId} did not complete the file-based protocol.`,
      details: { status: protocol.status },
    });
  }

  if (protocol.requiresHumanTurn === true && protocol.attached === false) {
    throw new TrailStepFailureError({
      code: "interactive_human_turn_unavailable",
      message: `Interactive agent step ${options.stepId} requires a human turn, but the session has no attached TTY.`,
      details: { stepId: options.stepId, attached: false },
    });
  }

  const humanTurns = readHumanTurns(protocol.humanTurns);
  if (protocol.requiresHumanTurn === true && humanTurns < 1) {
    throw new TrailStepFailureError({
      code: "interactive_human_turn_required",
      message: `Interactive agent step ${options.stepId} requires at least one human turn, but the session recorded ${humanTurns}. Ask the user, wait for their reply, and retry with trailstep continue --human-turns <actual count>.`,
      details: { stepId: options.stepId, humanTurns },
    });
  }

  const outputFile = requireProtocolString(protocol.outputFile, "outputFile", options.stepId);
  const output = await readPlainJsonFile(outputFile, {
    readCode: "interactive_output_missing",
    invalidCode: "interactive_output_invalid",
    message: `Interactive agent step ${options.stepId} completed without a valid output.json file.`,
  });

  const diagnostics = options.outputSchema.diagnostics(output);
  if (diagnostics.length > 0) {
    throw new TrailStepFailureError({
      code: "interactive_output_invalid",
      message: `Interactive agent step ${options.stepId} output.json failed schema validation: ${formatDiagnostics(diagnostics)}`,
      details: { diagnostics },
    });
  }

  return output;
}

async function readPlainJsonFile(
  path: string,
  failure: {
    readonly readCode: string;
    readonly invalidCode: string;
    readonly message: string;
  },
): Promise<PlainObject> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    throw new TrailStepFailureError({
      code: failure.readCode,
      message: failure.message,
      details: { path, cause: errorMessage(error) },
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    throw new TrailStepFailureError({
      code: failure.invalidCode,
      message: failure.message,
      details: { path, cause: errorMessage(error) },
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TrailStepFailureError({
      code: failure.invalidCode,
      message: `${failure.message} Expected a plain JSON object.`,
      details: { path },
    });
  }

  return parsed as PlainObject;
}

function requireProtocolString(value: unknown, field: string, stepId: string): string {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new TrailStepFailureError({
    code: "interactive_session_invalid",
    message: `Interactive agent step ${stepId} interactive.json is missing ${field}.`,
  });
}

/**
 * Human turns are agent-reported, so a malformed count is treated as zero for
 * the required-turn guard. Older protocols simply omit the field.
 */
function readHumanTurns(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function formatDiagnostics(
  diagnostics: readonly { readonly path: string; readonly message: string }[],
): string {
  return diagnostics.map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`).join("; ");
}
