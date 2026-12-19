import { rm, stat, writeFile } from "node:fs/promises";

import { isNodeError } from "../../../json/json.js";
import { archiveManifestPath, isStorageArchivePath } from "../artifacts/artifacts.js";
import { listRunSummaries } from "../summaries/summaries.js";
import { pathExists, storagePinPath, validateStorageRunId } from "./paths.js";

export async function pinRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  if (!(await pathExists(runDir))) {
    if (await pathExists(archiveManifestPath(options.runsRoot, options.runId))) {
      throw new Error(`Run ${options.runId} is archived; restore it before pinning.`);
    }
    throw new Error(`Run ${options.runId} does not exist.`);
  }
  await writeFile(
    storagePinPath(runDir),
    `${JSON.stringify({ schemaVersion: 1, pinnedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
}

export async function unpinRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  if (!(await pathExists(runDir))) {
    if (await pathExists(archiveManifestPath(options.runsRoot, options.runId))) {
      throw new Error(`Run ${options.runId} is archived; restore it before unpinning.`);
    }
    throw new Error(`Run ${options.runId} does not exist.`);
  }
  await rm(storagePinPath(runDir), { force: true });
}

export async function readStoragePinState(
  runDir: string,
): Promise<"absent" | "pinned" | "unreadable"> {
  try {
    await stat(storagePinPath(runDir));
    return "pinned";
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "absent";
    }
    return "unreadable";
  }
}

export async function listPinnedRunIds(options: {
  readonly cwd: string;
  readonly runsRoot: string;
}): Promise<string[]> {
  const summaries = (await listRunSummaries(options)).filter(
    (summary) =>
      summary.status !== "archived" && !isStorageArchivePath(options.runsRoot, summary.runDir),
  );
  const pinned: string[] = [];
  for (const summary of summaries) {
    if (await isRunPinned(summary.runDir)) {
      pinned.push(summary.runId);
    }
  }
  return pinned.sort();
}

async function isRunPinned(runDir: string): Promise<boolean> {
  const state = await readStoragePinState(runDir);
  if (state === "unreadable") {
    throw new Error(`Could not read the pin marker at ${storagePinPath(runDir)}.`);
  }
  return state === "pinned";
}
