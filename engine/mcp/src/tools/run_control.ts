/**
 * Run-control wrappers: `trst_answer` and `trst_resume` over the CLI
 * `answer --machine-json` / `continue --background --machine-json` contracts.
 */
import { isPlainObject } from "@trailstep/core";

import { runCliJson, stageTempJson } from "./cli_spawn.js";
import { errorEnvelope, ToolReportError } from "./tool_result.js";

export async function trstAnswer(options: {
  readonly runId: string;
  readonly waitId: string;
  readonly answer: unknown;
  readonly branchId?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  readonly homeDir?: string;
  readonly continueAfterAnswer?: boolean;
}): Promise<Record<string, unknown>> {
  if (!isPlainObject(options.answer)) {
    throw new ToolReportError(
      errorEnvelope(
        "usage_error",
        "Wait answer must be a plain JSON object (same rule as `trailstep answer`).",
      ),
    );
  }
  const staged = await stageTempJson(JSON.stringify(options.answer), "trailstep-mcp-answer-");
  try {
    const args = [
      "answer",
      options.runId,
      options.waitId,
      "--json-file",
      staged.path,
      ...(options.branchId === undefined ? [] : ["--branch", options.branchId]),
      ...(options.continueAfterAnswer === true ? ["--continue"] : []),
      "--machine-json",
    ];
    return await runCliJson({
      args,
      cwd: options.cwd ?? process.cwd(),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    });
  } finally {
    await staged.cleanup();
  }
}

export async function trstResume(options: {
  readonly runId: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  readonly homeDir?: string;
}): Promise<Record<string, unknown>> {
  return await runCliJson({
    args: ["continue", options.runId, "--background", "--machine-json"],
    cwd: options.cwd ?? process.cwd(),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
}
