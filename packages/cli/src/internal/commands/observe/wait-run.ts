import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isPlainObject } from "@trailstep/core";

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
  try {
    const parsed: unknown = JSON.parse(await readFile(join(runDir, "workflow-ref.json"), "utf8"));
    if (isPlainObject(parsed) && typeof parsed.workflowRef === "string") {
      return parsed.workflowRef;
    }
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw error;
    }
  }

  return undefined;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
