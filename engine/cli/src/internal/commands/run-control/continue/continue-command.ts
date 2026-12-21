import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  atomicWriteJson,
  authoring,
  isPlainObject,
  type PlainObject,
  readInteractiveSessionProtocol,
} from "@trailstep/core";

import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { projectScope } from "../../../project/scope/scope.js";
import { CliInputError } from "../../input/input.js";
import { findActiveInteractiveSessions } from "./active-interactive-sessions.js";
import type { ContinueCommandArgs } from "./continue-command.types.js";
import {
  continueWaitingRun,
  runBackgroundContinueHuman,
  runBackgroundContinueMachine,
  runContinueMachine,
} from "./continue-run.js";
import { parseContinueInvocation } from "./parse-continue-invocation.js";

interface InteractiveSessionProtocol {
  readonly raw: Record<string, unknown>;
  readonly status: string;
  readonly stepDir: string;
  readonly outputFile: string;
  readonly interactiveFile: string;
  readonly outputSchema: Record<string, unknown>;
  readonly outputMode?: string;
  readonly runDir?: string;
  readonly runRelativeStepDir?: string;
  readonly sessionDescriptionFile?: string;
  readonly requiresHumanTurn?: boolean;
  readonly attached?: boolean;
  readonly humanTurns?: number;
}

type SubmittedOutputArgs = Extract<
  ContinueCommandArgs,
  { readonly mode: "session-file" } | { readonly mode: "json-file" } | { readonly mode: "json" }
>;

interface ContinueTarget {
  readonly interactiveFile: string;
  readonly outputArgs: SubmittedOutputArgs | { readonly mode: "selected" };
}

export const continueCommand: CliCommand<ContinueCommandArgs> = {
  name: "continue",
  parseArgs: parseContinueInvocation,
  async run(args, context) {
    if (args.mode === "run") {
      if (args.background && args.machineJson) {
        return await runBackgroundContinueMachine(args.runNameOrRunDir, context);
      }
      if (args.background) {
        return await runBackgroundContinueHuman(args.runNameOrRunDir, context);
      }
      if (args.machineJson) {
        return await runContinueMachine(args.runNameOrRunDir, context);
      }
      return await continueWaitingRun(args.runNameOrRunDir, context);
    }

    const target = await resolveContinueTarget(args, context);
    const interactive = await loadInteractiveSession(target.interactiveFile);
    const humanTurns = args.humanTurns;
    enforceHumanTurnRequirement(interactive, humanTurns);
    const output = await loadSubmittedOutput(target.outputArgs, interactive, context);
    validateOutput(output, interactive.outputSchema);

    await atomicWriteJson(interactive.outputFile, output);
    await atomicWriteJson(target.interactiveFile, {
      ...interactive.raw,
      status: "completed",
      humanTurns: humanTurns ?? 0,
    });
    context.io.writeLine(
      interactive.outputMode === "session-file"
        ? `Interactive session completed: ${output.sessionFile as string}`
        : "Interactive session completed.",
    );
    return 0;
  },
};

async function resolveContinueTarget(
  args: ContinueCommandArgs,
  context: CliCommandContext,
): Promise<ContinueTarget> {
  if (args.mode === "select") {
    const interactiveFile = await promptForInteractiveSession(context);
    return { interactiveFile, outputArgs: { mode: "selected" } };
  }

  if (args.mode === "interactive-file") {
    return { interactiveFile: args.path, outputArgs: { mode: "selected" } };
  }

  if (args.mode === "run") {
    throw new CliInputError("Run continue is handled before interactive continue resolution.");
  }

  const interactiveFile = context.env?.TRAILSTEP_INTERACTIVE_FILE;
  if (!interactiveFile) {
    throw new CliInputError(
      "TRAILSTEP_INTERACTIVE_FILE is required to continue an active interactive TrailStep session.",
    );
  }

  return { interactiveFile, outputArgs: args };
}

async function promptForInteractiveSession(context: CliCommandContext): Promise<string> {
  if (!context.prompts) {
    throw new CliInputError(
      "No-argument continue requires prompts and cannot run non-interactively.",
    );
  }

  const scope = await projectScope(context);
  const sessions = await findActiveInteractiveSessions(scope.runsRoot);
  if (sessions.length === 0) {
    throw new CliInputError(
      `No active interactive TrailStep sessions found under ${scope.runsRoot}.`,
    );
  }

  const labels = sessions.map((session) => session.label);
  const selectedLabel = await context.prompts.select(
    "Select an active interactive session",
    labels,
  );
  const selected = sessions.find((session) => session.label === selectedLabel);
  if (!selected) {
    throw new CliInputError("Selected interactive session was not found.");
  }

  if (!context.prompts.confirm) {
    throw new CliInputError("No-argument continue requires confirmation prompts.");
  }

  const confirmed = await context.prompts.confirm(
    `Complete selected interactive session? ${selected.label}`,
  );
  if (!confirmed) {
    throw new CliInputError("Interactive session completion was not confirmed.");
  }

  return selected.interactiveFile;
}

async function loadInteractiveSession(
  interactiveFile: string,
): Promise<InteractiveSessionProtocol> {
  const read = await readInteractiveSessionProtocol(interactiveFile);
  if (read.status === "invalid") {
    throw new CliInputError(read.message);
  }

  const protocol = read.protocol;
  if (protocol.status !== "active") {
    throw new CliInputError("Active interactive session is not active.");
  }

  const stepDir = requireString(protocol.stepDir, "stepDir");
  const outputFile = requireString(protocol.outputFile, "outputFile");
  const protocolInteractiveFile = requireString(protocol.interactiveFile, "interactiveFile");
  const outputMode = requireOutputModeField(protocol.outputMode);
  const outputSchema = protocol.outputSchema;
  if (!isPlainObject(outputSchema)) {
    throw new CliInputError("Active interactive session is missing outputSchema.");
  }

  return {
    raw: protocol,
    status: "active",
    stepDir,
    outputFile,
    outputSchema,
    outputMode,
    interactiveFile: protocolInteractiveFile,
    runDir: typeof protocol.runDir === "string" ? protocol.runDir : undefined,
    runRelativeStepDir:
      typeof protocol.runRelativeStepDir === "string" ? protocol.runRelativeStepDir : undefined,
    sessionDescriptionFile:
      typeof protocol.sessionDescriptionFile === "string"
        ? protocol.sessionDescriptionFile
        : undefined,
    requiresHumanTurn: protocol.requiresHumanTurn === true ? true : undefined,
    attached: typeof protocol.attached === "boolean" ? protocol.attached : undefined,
    humanTurns:
      typeof protocol.humanTurns === "number" && Number.isSafeInteger(protocol.humanTurns)
        ? protocol.humanTurns
        : undefined,
  };
}

/**
 * A step that opts into `requiresHumanTurn` cannot be completed by an agent
 * that talked to nobody. The CLI guard is the primary enforcement point; the
 * core completion reader re-checks the persisted protocol.
 */
function enforceHumanTurnRequirement(
  interactive: InteractiveSessionProtocol,
  humanTurns: number | undefined,
): void {
  if (interactive.requiresHumanTurn !== true) {
    return;
  }

  if (interactive.attached === false) {
    throw new CliInputError(
      "interactive_human_turn_unavailable: This interactive step requires a human turn, but the session has no attached TTY. Run it in an interactive terminal so a human can answer.",
      { code: "interactive_human_turn_unavailable" },
    );
  }

  if ((humanTurns ?? 0) < 1) {
    throw new CliInputError(
      "interactive_human_turn_required: This interactive step requires at least one human turn. Ask the user, wait for their reply, and retry with --human-turns <actual count> (at least 1).",
      { code: "interactive_human_turn_required" },
    );
  }
}

function requireOutputModeField(value: unknown): "session-file" | "json" {
  if (value === "session-file" || value === "json") {
    return value;
  }

  throw new CliInputError("Active interactive session is missing outputMode.");
}

function requireString(value: unknown, field: string): string {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new CliInputError(`Active interactive session is missing ${field}.`);
}

function resolveAgainstStepDir(stepDir: string, userPath: string): string {
  return isAbsolute(userPath) ? userPath : resolve(stepDir, userPath);
}

async function loadSubmittedOutput(
  args: ContinueTarget["outputArgs"],
  interactive: InteractiveSessionProtocol,
  context: CliCommandContext,
): Promise<PlainObject> {
  if (args.mode === "selected") {
    if (interactive.outputMode === "session-file") {
      if (!interactive.sessionDescriptionFile) {
        throw new CliInputError("Active interactive session is missing sessionDescriptionFile.");
      }
      return loadSessionFileOutput(
        interactive,
        interactive.sessionDescriptionFile,
        interactive.sessionDescriptionFile,
      );
    }

    requireOutputMode(interactive, "json");
    if (!context.prompts) {
      throw new CliInputError("JSON interactive continue requires prompts for JSON text.");
    }
    return parsePlainJsonObject(
      "interactive JSON",
      await context.prompts.text("Enter JSON output"),
    );
  }

  if (args.mode === "session-file") {
    requireOutputMode(interactive, "session-file");
    return loadSessionFileOutput(
      interactive,
      resolveAgainstStepDir(interactive.stepDir, args.path),
      args.path,
    );
  }

  requireOutputMode(interactive, "json");
  if (args.mode === "json") {
    return parsePlainJsonObject("--json", args.json);
  }

  const jsonFile = resolveAgainstStepDir(interactive.stepDir, args.path);
  let contents: string;
  try {
    contents = await readFile(jsonFile, "utf8");
  } catch (error) {
    throw new CliInputError(`Unable to read JSON file: ${args.path}`, { cause: error });
  }
  return parsePlainJsonObject(`JSON file ${args.path}`, contents);
}

async function loadSessionFileOutput(
  interactive: InteractiveSessionProtocol,
  sessionFile: string,
  displayPath: string,
): Promise<PlainObject> {
  const sessionFileContents = await readSessionFile(sessionFile, displayPath);
  if (sessionFileContents.trim().length === 0) {
    throw new CliInputError(`Session file is empty: ${displayPath}`);
  }

  const runDir = interactive.runDir ?? inferRunDir(interactive);
  return { sessionFile: toRunRelativePath(runDir, sessionFile) };
}

function requireOutputMode(
  interactive: InteractiveSessionProtocol,
  expected: "session-file" | "json",
): void {
  if (interactive.outputMode !== undefined && interactive.outputMode !== expected) {
    throw new CliInputError(
      `Active interactive session expects ${interactive.outputMode} output, not ${expected}.`,
    );
  }
}

function parsePlainJsonObject(label: string, source: string): PlainObject {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new CliInputError(`${label} must be valid JSON.`, { cause: error });
  }

  if (!isPlainObject(value)) {
    throw new CliInputError(`${label} must contain a plain JSON object.`);
  }

  return value;
}

function validateOutput(output: PlainObject, outputSchema: Record<string, unknown>): void {
  const schema = authoring.jsonSchema<PlainObject>(outputSchema);
  const diagnostics = schema.diagnostics(output);
  if (diagnostics.length > 0) {
    throw new CliInputError(
      `Interactive output failed schema validation: ${diagnostics
        .map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`)
        .join("; ")}`,
    );
  }
}

async function readSessionFile(path: string, displayPath: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new CliInputError(`Unable to read session file: ${displayPath}`, { cause: error });
  }
}

function inferRunDir(interactive: InteractiveSessionProtocol): string {
  if (!interactive.runRelativeStepDir) {
    throw new CliInputError("Active interactive session is missing runDir.");
  }

  return resolve(interactive.stepDir, ...interactive.runRelativeStepDir.split("/").map(() => ".."));
}

function toRunRelativePath(runDir: string, absolutePath: string): string {
  return relative(runDir, absolutePath).replaceAll("\\", "/");
}
