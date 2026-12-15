import { stat } from "node:fs/promises";
import { join, sep } from "node:path";

import { isNodeError } from "../../../json/json.js";
import { validateRunIdentifier } from "../run-store.js";

export function storageArchiveDir(runsRoot: string): string {
  return join(runsRoot, ".archive");
}

export function isStorageArchivePath(runsRoot: string, runDir: string): boolean {
  const archiveDir = storageArchiveDir(runsRoot);
  return runDir === archiveDir || runDir.startsWith(`${archiveDir}${sep}`);
}

export function storagePinPath(runDir: string): string {
  return join(runDir, ".trailstep-pin.json");
}

export function archivePayloadPath(runsRoot: string, runId: string): string {
  return join(storageArchiveDir(runsRoot), `${runId}.json.gz`);
}

export function archiveManifestPath(runsRoot: string, runId: string): string {
  return join(storageArchiveDir(runsRoot), `${runId}.manifest.json`);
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
