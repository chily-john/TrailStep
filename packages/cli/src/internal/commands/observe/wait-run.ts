import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isPlainObject } from "@trailstep/core";
import { CliInputError } from "../input/input.js";

export {
  findLatestPendingWait,
  readEventsForRun,
  readWaitAnswerFile,
} from "@trailstep/core";

export async function writeRunWorkflowRef(runDir: string, workflowRef: string): Promise<void> {
  await writeFile(
    join(runDir, "workflow-ref.json"),
    `${JSON.stringify({ workflowRef }, null, 2)}\n`,
    "utf8",
  );
}

export async function readRunWorkflowRef(runDir: string): Promise<string | undefined> {
  const path = join(runDir, "workflow-ref.json");
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw new CliInputError(`Unable to read run workflow reference: ${path}`, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    throw new CliInputError(`Invalid JSON in run workflow reference: ${path}`, { cause: error });
  }
  if (isPlainObject(parsed) && typeof parsed.workflowRef === "string") {
    return parsed.workflowRef;
  }

  return undefined;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
