import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  atomicWriteJson,
  isPlainObject,
  listWaitCancellationAmbiguities,
  selectCurrentLifecycleCycle,
} from "@trailstep/core";
import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import {
  findPendingWaitsById,
  readEventsForRun,
  readWaitAnswerFile,
  resolveRunDirectory,
  waitEventBranchId,
} from "../../wait-run/wait-run.js";
import { continueCommand } from "../continue/continue-command.js";

export interface AnswerCommandArgs {
  readonly runNameOrRunDir: string;
  readonly waitId: string;
  readonly branchId?: string;
  readonly json?: string;
  readonly jsonFile?: string;
  readonly continueAfterAnswer?: boolean;
}

export const answerCommand: CliCommand<AnswerCommandArgs> = {
  name: "answer",
  parseArgs(argv: readonly string[]): AnswerCommandArgs {
    return parseAnswerInvocation(argv);
  },
  async run(args: AnswerCommandArgs, context: CliCommandContext): Promise<number> {
    const resolvedRun = await resolveRunDirectory(args.runNameOrRunDir, context);
    const events = await readEventsForRun(resolvedRun.runDir);
    const cycleEvents = selectCurrentLifecycleCycle(events);
    const pendingWaits = findPendingWaitsById(cycleEvents, args.waitId);
    const candidates =
      args.branchId === undefined
        ? pendingWaits
        : pendingWaits.filter((event) => waitEventBranchId(event) === args.branchId);

    if (candidates.length === 0) {
      const ambiguities = listWaitCancellationAmbiguities(cycleEvents).filter(
        (ambiguity) =>
          ambiguity.wait.payload.waitId === args.waitId &&
          (args.branchId === undefined || waitEventBranchId(ambiguity.wait) === args.branchId),
      );
      if (ambiguities.length > 0) {
        const branchIds = [
          ...new Set(ambiguities.map((ambiguity) => waitEventBranchId(ambiguity.wait))),
        ];
        context.io.writeError(
          `Wait ${args.waitId} in run ${args.runNameOrRunDir} may have been cancelled by a legacy step.cancelled event without branch identity (branches: ${branchIds.join(
            ", ",
          )}). Refusing to guess which branch it terminated; the trail is preserved for recovery.`,
        );
        return 1;
      }
      context.io.writeError(
        args.branchId === undefined
          ? `Pending wait not found: ${args.waitId} in run ${args.runNameOrRunDir}.`
          : `Pending wait not found: ${args.waitId} on branch ${args.branchId} in run ${args.runNameOrRunDir}.`,
      );
      return 1;
    }

    if (candidates.length > 1) {
      // Addressing a wait by id alone must never guess: on parallel tracks the
      // same waitId can be pending on several branches at once.
      const branchIds = [...new Set(candidates.map(waitEventBranchId))];
      context.io.writeError(
        `Ambiguous wait id ${args.waitId} is pending on ${candidates.length} waits across branches: ${branchIds.join(
          ", ",
        )}. Re-run with --branch <branchId>.`,
      );
      return 1;
    }

    const waitStarted = candidates[0];
    if (!waitStarted) {
      context.io.writeError(
        `Pending wait not found: ${args.waitId} in run ${args.runNameOrRunDir}.`,
      );
      return 1;
    }

    const answerFile = readWaitAnswerFile(waitStarted);
    if (!answerFile) {
      context.io.writeError(
        `Wait ${args.waitId} in run ${args.runNameOrRunDir} has no answer artifact.`,
      );
      return 1;
    }

    const answer = await loadAnswerJson(args, context.cwd);
    const outputPath = join(resolvedRun.runDir, answerFile);
    await atomicWriteJson(outputPath, answer);
    context.io.writeLine(`Wrote wait answer: ${outputPath}`);

    if (args.continueAfterAnswer) {
      return await continueCommand.run(
        { mode: "run", runNameOrRunDir: args.runNameOrRunDir },
        context,
      );
    }

    return 0;
  },
};

function parseAnswerInvocation(argv: readonly string[]): AnswerCommandArgs {
  const [, runNameOrRunDir, waitId, ...rest] = argv;
  if (!runNameOrRunDir || !waitId) {
    throw new CliUsageError("trailstep answer requires <runNameOrRunDir> <waitId>.");
  }

  let branchId: string | undefined;
  let json: string | undefined;
  let jsonFile: string | undefined;
  let continueAfterAnswer = false;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--branch") {
      branchId = requireValue(rest, index, "--branch");
      index += 1;
      continue;
    }
    if (arg === "--json") {
      json = requireValue(rest, index, "--json");
      index += 1;
      continue;
    }
    if (arg === "--json-file") {
      jsonFile = requireValue(rest, index, "--json-file");
      index += 1;
      continue;
    }
    if (arg === "--continue") {
      continueAfterAnswer = true;
      continue;
    }
    throw new CliUsageError(`Unknown trailstep answer option: ${arg}`);
  }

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
  };
}

function requireValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value) {
    throw new CliUsageError(`${flag} requires a value.`);
  }
  return value;
}

async function loadAnswerJson(args: AnswerCommandArgs, cwd: string): Promise<unknown> {
  const text = args.json ?? (await readFile(join(cwd, args.jsonFile ?? ""), "utf8"));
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
