import { rm } from "node:fs/promises";

import {
  archiveManifestPath,
  archivePayloadPath,
  pathExists,
  RUNS_ARCHIVE_DIR_NAME,
  validateStorageRunId,
} from "../../artifacts/artifacts.js";
import { readArchiveManifest } from "./archive.js";
import { assertSafeDirectoryChain } from "./directory-guard.js";
import { assertRunOwnershipProvedAbsent, assessStorageEligibility } from "./eligibility.js";
import { readStoragePinState } from "./pin.js";

export async function deleteRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  if (await pathExists(runDir)) {
    // Explicit deletion is an operator action, so a non-terminal run is allowed.
    // Ownership must still be proved safe: a live, malformed, unreadable or
    // unassessable lock is never treated as absence.
    await assertRunOwnershipProvedAbsent(runDir, options.runId, "deleted");
    const pinState = await readStoragePinState(runDir);
    if (pinState === "pinned") {
      throw new Error(`Run ${options.runId} is pinned and cannot be deleted.`);
    }
    if (pinState === "unreadable") {
      throw new Error(`Run ${options.runId} has an unreadable pin marker and cannot be deleted.`);
    }
    await rm(runDir, { recursive: true, force: true });
    return;
  }
  const manifestRead = await readArchiveManifest(options.runsRoot, options.runId);
  if (manifestRead.problem !== undefined) {
    const reason =
      manifestRead.problem.code === "unreadable"
        ? "an unreadable archive manifest"
        : `an unsupported or invalid archive manifest (${manifestRead.problem.code})`;
    throw new Error(
      `Run ${options.runId} has ${reason} and cannot be deleted: ${manifestRead.problem.message}`,
    );
  }
  if (manifestRead.manifest === undefined) {
    throw new Error(`Run ${options.runId} does not exist.`);
  }
  if (manifestRead.manifest.pinned === true) {
    throw new Error(`Run ${options.runId} is pinned and cannot be deleted.`);
  }
  await deleteArchivedRun(options);
}

export async function deleteArchivedRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
}): Promise<void> {
  await validateStorageRunId(options.runsRoot, options.runId);
  const archiveContainer = await assertSafeDirectoryChain(options.runsRoot, [
    RUNS_ARCHIVE_DIR_NAME,
  ]);
  if (archiveContainer === "missing") {
    return;
  }
  await rm(archivePayloadPath(options.runsRoot, options.runId), { force: true });
  await rm(archiveManifestPath(options.runsRoot, options.runId), { force: true });
}

/** Automatic delete-hot must prove the same positive eligibility as archive. */
export async function deleteEligibleHotRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  const assessment = await assessStorageEligibility({ runDir });
  if (!assessment.eligible) {
    throw new Error(
      `Run ${options.runId} is no longer storage-eligible and cannot be deleted by gc: ${assessment.message}`,
    );
  }
  await rm(runDir, { recursive: true, force: true });
}
