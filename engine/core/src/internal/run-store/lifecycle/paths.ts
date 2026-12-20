import { stat } from "node:fs/promises";
import { join } from "node:path";

import { isNodeError } from "../../../json/json.js";
import { storageArchiveDir } from "../artifacts/artifacts.js";
import { validateRunIdentifier } from "../run-store.js";

export { storageArchiveDir };

export function storagePinPath(runDir: string): string {
  return join(runDir, ".trailstep-pin.json");
}

export async function validateStorageRunId(runsRoot: string, runId: string): Promise<string> {
  const validated = await validateRunIdentifier(runId, {
    cwd: process.cwd(),
    runsRoot,
    access: "mutate",
    form: "name",
  });
  return validated.runDir;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}
