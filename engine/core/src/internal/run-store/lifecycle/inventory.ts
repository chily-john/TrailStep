import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  STORAGE_CLEANER_PROTOCOL_VERSION,
  type StorageCleanerRunEligibility,
  type StorageCleanerRunEntry,
  type StorageCleanerRunInventory,
} from "../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError, isRecord } from "../../../json/json.js";
import {
  archiveManifestRunIdFromEntry,
  branchStatePath,
  branchStatesDirPath,
  isReservedRunsRootEntry,
  runStatePath,
} from "../artifacts/artifacts.js";
import { readFirstEventBounded } from "../events/events.js";
import {
  archiveManifestProblemWarning,
  assessStorageEligibility,
  readArchiveManifests,
} from "./storage/storage.js";

const DEFAULT_MAX_INVENTORY_ENTRIES = 2000;
const DEFAULT_INVENTORY_DEADLINE_MS = 10_000;
const DEFAULT_MAX_BRANCH_STATE_PATHS = 256;
const RUN_NAME_EVENTS_MAX_BYTES = 64 * 1024;
const BRANCH_STATE_SUFFIX = ".state.json";

export interface CollectStorageLifecycleRunInventoryOptions {
  readonly runsRoot: string;
  readonly trailstepRoot: string;
  readonly now?: Date;
  readonly maxEntries?: number;
  readonly deadlineMs?: number;
  readonly maxBranchStatePaths?: number;
}

/**
 * Compose one bounded run inventory for storage cleaners from hot run
 * directories and archive manifests.
 *
 * Hot-run state documents are only enumerated (paths), never read: a cleaner
 * owns bounded state reads. Run names come from the bounded head read of the
 * first event, never from a directory suffix. Missing runs/branches roots and
 * absent branches directories are normal empty scans; unreadable, non-regular
 * or truncated inputs fail closed through `complete: false` and warnings.
 */
export async function collectStorageLifecycleRunInventory(
  options: CollectStorageLifecycleRunInventoryOptions,
): Promise<StorageCleanerRunInventory> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_INVENTORY_ENTRIES;
  const deadlineMs = options.deadlineMs ?? DEFAULT_INVENTORY_DEADLINE_MS;
  const maxBranchStatePaths = options.maxBranchStatePaths ?? DEFAULT_MAX_BRANCH_STATE_PATHS;
  const startedAt = Date.now();
  const warnings: string[] = [];
  const entries: StorageCleanerRunEntry[] = [];
  let complete = true;
  let capWarned = false;
  let deadlineWarned = false;

  const markIncomplete = (reason: string): void => {
    complete = false;
    warnings.push(reason);
  };

  const deadlineExceeded = (): boolean => {
    if (Date.now() - startedAt < deadlineMs) {
      return false;
    }
    if (!deadlineWarned) {
      deadlineWarned = true;
      markIncomplete(`Run inventory exceeded the ${deadlineMs}ms deadline and is incomplete.`);
    }
    return true;
  };

  const hasEntryBudget = (): boolean => {
    if (entries.length < maxEntries) {
      return true;
    }
    if (!capWarned) {
      capWarned = true;
      markIncomplete(`Run inventory reached the ${maxEntries}-entry cap and is incomplete.`);
    }
    return false;
  };

  const hotNames = await readHotRunNames(options.runsRoot, (warning) => {
    markIncomplete(warning);
  });

  let canContinue = true;
  for (const runId of hotNames) {
    if (!canContinue) {
      break;
    }
    if (deadlineExceeded()) {
      canContinue = false;
      break;
    }
    if (!hasEntryBudget()) {
      canContinue = false;
      break;
    }
    const runDir = join(options.runsRoot, runId);
    const branchEnumeration = await collectBranchStatePaths({
      runDir,
      runId,
      maxBranchStatePaths,
      onIncomplete: markIncomplete,
    });
    const runName = await readHotRunName({
      runDir,
      runId,
      onWarning: (warning) => warnings.push(warning),
    });
    const eligibility = await mapHotRunEligibility({
      runDir,
      runId,
      onWarning: (warning) => warnings.push(warning),
    });
    entries.push({
      runId,
      ...(runName === undefined ? {} : { runName }),
      archived: false,
      runDir,
      statePath: runStatePath(runDir),
      branchStatePaths: branchEnumeration,
      eligibility,
    });
  }

  if (canContinue && !deadlineExceeded()) {
    const archiveScan = await readArchiveManifests(options.runsRoot);
    for (const manifest of archiveScan.manifests) {
      if (deadlineExceeded() || !hasEntryBudget()) {
        canContinue = false;
        break;
      }
      const pinned = manifest.pinned === true;
      entries.push({
        runId: manifest.runId,
        archived: true,
        eligibility: {
          eligible: !pinned,
          source: "archive",
          code: pinned ? "archive-pinned" : "eligible",
          message: pinned
            ? "Archived run is pinned."
            : "Archived run is eligible for cleaner actions.",
          ...(manifest.workflowId === undefined ? {} : { workflowId: manifest.workflowId }),
        },
      });
    }
    for (const problem of archiveScan.problems) {
      warnings.push(archiveManifestProblemWarning(problem));
      const runId = archiveManifestRunIdFromEntry(problem.entry);
      if (runId === undefined) {
        markIncomplete(`Archived manifest ${problem.entry} does not identify a run.`);
        continue;
      }
      if (!canContinue || deadlineExceeded() || !hasEntryBudget()) {
        canContinue = false;
        break;
      }
      entries.push({
        runId,
        archived: true,
        eligibility: {
          eligible: false,
          source: "archive",
          code: problem.code === "unreadable" ? "inventory-unreadable" : "archive-invalid",
          message: problem.message,
        },
      });
    }
  }

  return {
    schemaVersion: STORAGE_CLEANER_PROTOCOL_VERSION,
    complete,
    entries,
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

async function readHotRunNames(
  runsRoot: string,
  onIncomplete: (warning: string) => void,
): Promise<string[]> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(runsRoot, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    onIncomplete(`Runs root ${runsRoot} could not be read: ${errorMessage(error)}`);
    return [];
  }
  return dirents
    .filter((entry) => !isReservedRunsRootEntry(entry.name) && entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

async function collectBranchStatePaths(options: {
  readonly runDir: string;
  readonly runId: string;
  readonly maxBranchStatePaths: number;
  readonly onIncomplete: (warning: string) => void;
}): Promise<string[]> {
  const branchesDir = branchStatesDirPath(options.runDir);
  try {
    const stats = await lstat(branchesDir);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      options.onIncomplete(
        `Branches path for run ${options.runId} is not a regular directory: ${branchesDir}`,
      );
      return [];
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    options.onIncomplete(
      `Branches path for run ${options.runId} could not be inspected: ${errorMessage(error)}`,
    );
    return [];
  }

  let dirents: Dirent[];
  try {
    dirents = await readdir(branchesDir, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    options.onIncomplete(
      `Branches directory for run ${options.runId} could not be read: ${errorMessage(error)}`,
    );
    return [];
  }

  const branchIds = dirents
    .filter((entry) => entry.isFile() && entry.name.endsWith(BRANCH_STATE_SUFFIX))
    .map((entry) => entry.name.slice(0, -BRANCH_STATE_SUFFIX.length))
    .filter((branchId) => branchId.length > 0)
    .sort((left, right) => left.localeCompare(right));

  if (branchIds.length > options.maxBranchStatePaths) {
    options.onIncomplete(
      `Run ${options.runId} has more than ${options.maxBranchStatePaths} branch state files; branch state paths were truncated.`,
    );
  }
  return branchIds
    .slice(0, options.maxBranchStatePaths)
    .map((branchId) => branchStatePath(options.runDir, branchId));
}

async function readHotRunName(options: {
  readonly runDir: string;
  readonly runId: string;
  readonly onWarning: (warning: string) => void;
}): Promise<string | undefined> {
  const read = await readFirstEventBounded({
    eventsFile: join(options.runDir, "events.jsonl"),
    maxBytes: RUN_NAME_EVENTS_MAX_BYTES,
  });
  if (read.status === "unreadable") {
    options.onWarning(`Run ${options.runId} events head could not be read; runName omitted.`);
    return undefined;
  }
  if (read.status !== "ok" || !read.complete || read.event === undefined) {
    return undefined;
  }
  if (read.event.type !== "workflow.started") {
    return undefined;
  }
  const payload = read.event.payload;
  if (!isRecord(payload)) {
    return undefined;
  }
  const runName = payload.runName;
  return typeof runName === "string" && runName.length > 0 ? runName : undefined;
}

async function mapHotRunEligibility(options: {
  readonly runDir: string;
  readonly runId: string;
  readonly onWarning: (warning: string) => void;
}): Promise<StorageCleanerRunEligibility> {
  try {
    const assessment = await assessStorageEligibility({ runDir: options.runDir });
    return {
      eligible: assessment.eligible,
      source: "hot-run",
      code: assessment.code,
      message: assessment.message,
      eventRead: assessment.eventRead,
      lock: assessment.lock,
      ...(assessment.terminalState === undefined
        ? {}
        : { terminalState: assessment.terminalState }),
      ...(assessment.workflowId === undefined ? {} : { workflowId: assessment.workflowId }),
    };
  } catch (error) {
    const message = `Eligibility for run ${options.runId} could not be assessed: ${errorMessage(error)}`;
    options.onWarning(message);
    return {
      eligible: false,
      source: "hot-run",
      code: "inventory-unreadable",
      message,
    };
  }
}
