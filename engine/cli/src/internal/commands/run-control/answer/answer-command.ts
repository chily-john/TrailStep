import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  isPlainObject,
  persistWaitAnswer,
  readWaitQuestion,
  resolveWaitAnswerTarget,
  type WaitAnswerTargetResolution,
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
import { CliInputError } from "../../input/input.js";
import { readEventsForRun } from "../../observe/observe.js";
import { continueCommand, startContinueInBackground } from "../continue/continue.js";

export interface AnswerCommandArgs {
  readonly runNameOrRunDir: string;
  readonly waitId: string;
  readonly branchId?: string;
  readonly json?: string;
  readonly jsonFile?: string;
  readonly continueAfterAnswer?: boolean;
  readonly machineJson?: boolean;
}

export const answerCommand: CliCommand<AnswerCommandArgs> = {
  name: "answer",
  parseArgs(argv: readonly string[]): AnswerCommandArgs {
    return parseAnswerInvocation(argv);
  },
  async run(args: AnswerCommandArgs, context: CliCommandContext): Promise<number> {
    const resolvedRun = await runDirectoryFor(args.runNameOrRunDir, context);
    const events = await readEventsForRun(resolvedRun.runDir);
    const target = resolveWaitAnswerTarget({
      events,
      waitId: args.waitId,
      ...(args.branchId === undefined ? {} : { branchId: args.branchId }),
    });
    if (target.status !== "found") {
      const message = renderTargetError(target, args.runNameOrRunDir);
      if (args.machineJson) {
        throw new CliCommandError(machineTargetCode(target), message, {
          details: {
            runId: args.runNameOrRunDir,
            runDir: resolvedRun.runDir,
            waitId: args.waitId,
            ...(args.branchId === undefined ? {} : { branchId: args.branchId }),
          },
        });
      }
      context.io.writeError(message);
      return 1;
    }

    const answer = await loadAnswerJson(args, context.cwd);
    const persisted = await persistWaitAnswer({
      runDir: resolvedRun.runDir,
      answerFile: target.answerFile,
      ...(target.requestFile === undefined ? {} : { requestFile: target.requestFile }),
      answer,
    });
    if (persisted.status !== "persisted") {
      if (args.machineJson) {
        throw new CliCommandError("wait_answer_failed", persisted.message, {
          details: {
            runDir: resolvedRun.runDir,
            waitId: args.waitId,
            branchId: target.branchId,
          },
        });
      }
      context.io.writeError(persisted.message);
      return 1;
    }
    if (!args.machineJson) {
      context.io.writeLine(`Wrote wait answer: ${persisted.answerPath}`);
    }

    if (args.continueAfterAnswer) {
      if (!args.machineJson) {
        return await continueCommand.run(
          { mode: "run", runNameOrRunDir: args.runNameOrRunDir },
          context,
        );
      }
      const baseResult = {
        persisted: true,
        runDir: resolvedRun.runDir,
        waitId: args.waitId,
        branchId: target.branchId,
        answerFile: persisted.answerFile,
        question: readWaitQuestion(target.wait),
        recommendation: JSON.stringify(answer),
      };
      const continued = await startContinueInBackground({
        runId: resolvedRun.runDir,
        cwd: context.cwd,
        env: context.env,
        machineJson: true,
      });
      if (!continued.resumed || continued.error !== undefined) {
        throw new CliCommandError(
          continued.code ?? "continue_not_started",
          continued.error ?? "Continue after answer did not start.",
          { details: { ...baseResult, continued } },
        );
      }
      return emitMachineSuccess(context.io, { ...baseResult, continued });
    }

    if (args.machineJson) {
      return emitMachineSuccess(context.io, {
        persisted: true,
        runDir: resolvedRun.runDir,
        waitId: args.waitId,
        branchId: target.branchId,
        answerFile: persisted.answerFile,
        question: readWaitQuestion(target.wait),
        recommendation: JSON.stringify(answer),
      });
    }

    return 0;
  },
};

function machineTargetCode(
  target: Exclude<WaitAnswerTargetResolution, { status: "found" }>,
): string {
  switch (target.status) {
    case "not-found":
      return "wait_not_found";
    case "ambiguous":
      return "wait_target_ambiguous";
    case "legacy-cancel-ambiguous":
      return "wait_target_ambiguous";
    case "no-answer-artifact":
      return "wait_not_answerable";
  }
}

function renderTargetError(
  target: Exclude<WaitAnswerTargetResolution, { status: "found" }>,
  displayName: string,
): string {
  switch (target.status) {
    case "legacy-cancel-ambiguous":
      return `Wait ${target.waitId} in run ${displayName} may have been cancelled by a legacy step.cancelled event without branch identity (branches: ${target.branchIds.join(
        ", ",
      )}). Refusing to guess which branch it terminated; the trail is preserved for recovery.`;
    case "not-found":
      return target.branchId === undefined
        ? `Pending wait not found: ${target.waitId} in run ${displayName}.`
        : `Pending wait not found: ${target.waitId} on branch ${target.branchId} in run ${displayName}.`;
    case "ambiguous":
      return `Ambiguous wait id ${target.waitId} is pending on ${target.count} waits across branches: ${target.branchIds.join(
        ", ",
      )}. Re-run with --branch <branchId>.`;
    case "no-answer-artifact":
      return `Wait ${target.waitId} in run ${displayName} has no answer artifact.`;
  }
}

function parseAnswerInvocation(argv: readonly string[]): AnswerCommandArgs {
  if (argv[0] !== "answer") {
    throw new CliUsageError("Expected answer command.");
  }

  const positionals: string[] = [];
  const flags = parseCommandFlags(argv.slice(1), {
    commandLabel: "trailstep answer",
    booleanFlags: COMMAND_FLAG_SPECS.answer.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.answer.valueFlags,
    positionals,
    formatMissingValue: (option) => `${option} requires a value.`,
  });
  const [runNameOrRunDir, waitId, ...extra] = positionals;
  if (!runNameOrRunDir || !waitId) {
    throw new CliUsageError("trailstep answer requires <runNameOrRunDir> <waitId>.");
  }
  if (extra.length > 0) {
    throw new CliUsageError(`Unknown option for trailstep answer: ${extra[0]}`);
  }

  const branchId = flags.branch;
  const json = flags.json;
  const jsonFile = flags["json-file"];
  const continueAfterAnswer = flags.continue === "true";

  const machineJson = flags["machine-json"] === "true";

  if (
    (json === undefined && jsonFile === undefined) ||
    (json !== undefined && jsonFile !== undefined)
  ) {
    throw new CliUsageError("trailstep answer requires exactly one of --json or --json-file.");
  }

  return {
    runNameOrRunDir,
    waitId,
    ...(branchId === undefined ? {} : { branchId }),
    ...(json === undefined ? {} : { json }),
    ...(jsonFile === undefined ? {} : { jsonFile }),
    ...(continueAfterAnswer ? { continueAfterAnswer } : {}),
    ...(machineJson ? { machineJson } : {}),
  };
}

async function loadAnswerJson(args: AnswerCommandArgs, cwd: string): Promise<unknown> {
  let text = args.json;
  if (text === undefined) {
    try {
      text = await readFile(resolve(cwd, args.jsonFile ?? ""), "utf8");
    } catch (error) {
      throw new CliInputError(`Unable to read wait answer JSON file: ${args.jsonFile ?? ""}`, {
        cause: error,
      });
    }
  }
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch (error) {
    throw new CliUsageError(
      `Wait answer JSON is invalid: ${error instanceof Error ? error.message : "parse failed"}`,
    );
  }

  if (!isPlainObject(answer)) {
    throw new CliUsageError("Wait answer JSON must be a plain JSON object.");
  }

  return answer;
}
