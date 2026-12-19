import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isPlainObject } from "../../../json/json.js";
import { isWaitAnswerArtifactPath } from "../artifacts/artifacts.js";

/**
 * The single answered-wait predicate: a branch wait is answered only when its
 * recorded answer artifact exists on disk. Both `findAnsweredParallelBranches`
 * (continue routing) and the retry planner's `wait-answered` selection call
 * this, so the answer-file check exists once.
 */
export async function isWaitAnswered(runDir: string, wait: unknown): Promise<boolean> {
  if (!isPlainObject(wait)) return false;
  // A check wait is self-evaluating: it has no answer artifact and a continue
  // re-runs the check callback on its branch, so it is always resumable.
  if (wait.kind === "check") return true;
  const artifactPaths = wait.artifactPaths;
  if (!isPlainObject(artifactPaths)) return false;
  const answerFile = artifactPaths.answerFile;
  if (typeof answerFile !== "string" || !isWaitAnswerArtifactPath(answerFile)) return false;
  try {
    await readFile(join(runDir, answerFile), "utf8");
    return true;
  } catch {
    return false;
  }
}
