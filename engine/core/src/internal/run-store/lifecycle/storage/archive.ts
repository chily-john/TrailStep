import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { errorMessage, isNodeError } from "../../../../json/json.js";
import {
  ARCHIVE_MANIFEST_SCHEMA_VERSION,
  ARCHIVE_PAYLOAD_FORMAT,
  type ArchiveManifest,
  type ArchiveManifestProblem,
  type ArchiveManifestReadResult,
  type ArchiveManifestScan,
  archiveManifestEntryName,
  archiveManifestPath,
  archiveManifestRunIdFromEntry,
  archivePayloadPath,
  isArchiveManifestEntry,
  parseArchiveManifest,
  pathExists,
  RUNS_ARCHIVE_DIR_NAME,
  storageArchiveDir,
  validateStorageRunId,
} from "../../artifacts/artifacts.js";
import { RUNS_ROOT_STAGING_DIR_NAME } from "../../run-store.js";
import { extractTarGzPayload, writeTarGzPayload } from "../archive/archive.js";
import {
  assertSafeDirectoryChain,
  ensureRealDirectoryChain,
  inspectDirectoryChain,
} from "./directory-guard.js";
import { assessStorageEligibility, type StorageEligibilityAssessment } from "./eligibility.js";

export async function archiveRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
  readonly now?: Date;
  /** Test seam for failure injection; production uses `writeTarGzPayload`. */
  readonly writePayload?: (sourceDir: string, destinationPath: string) => Promise<void>;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  const assessment = await assessStorageEligibility({ runDir });
  if (!assessment.eligible) {
    throw archiveIneligibilityError(options.runId, assessment, "not");
  }

  // Revalidate immediately before the protective write/removal transition.
  // This narrows the window but does NOT solve TOCTOU; D5 owns atomic
  // exclusion between execution acquisition and destructive transitions.
  const boundaryAssessment = await assessStorageEligibility({ runDir });
  if (!boundaryAssessment.eligible) {
    throw archiveIneligibilityError(options.runId, boundaryAssessment, "no longer");
  }

  await ensureRealDirectoryChain(options.runsRoot, [RUNS_ARCHIVE_DIR_NAME]);
  const manifest: ArchiveManifest = {
    schemaVersion: ARCHIVE_MANIFEST_SCHEMA_VERSION,
    payloadFormat: ARCHIVE_PAYLOAD_FORMAT,
    runId: options.runId,
    archivedAt: (options.now ?? new Date()).toISOString(),
    sourceRunDir: runDir,
    ...(boundaryAssessment.workflowId === undefined
      ? {}
      : { workflowId: boundaryAssessment.workflowId }),
    ...(boundaryAssessment.lastTimestamp === undefined
      ? {}
      : { lastTimestamp: boundaryAssessment.lastTimestamp }),
    ...(boundaryAssessment.terminalState === undefined
      ? {}
      : { status: boundaryAssessment.terminalState }),
  };
  await writeArchivePair({
    runDir,
    payloadPath: archivePayloadPath(options.runsRoot, options.runId),
    manifestPath: archiveManifestPath(options.runsRoot, options.runId),
    manifestText: `${JSON.stringify(manifest, null, 2)}\n`,
    writePayload: options.writePayload ?? writeTarGzPayload,
  });
  await rm(runDir, { recursive: true, force: true });
}

async function writeArchivePair(options: {
  readonly runDir: string;
  readonly payloadPath: string;
  readonly manifestPath: string;
  readonly manifestText: string;
  readonly writePayload: (sourceDir: string, destinationPath: string) => Promise<void>;
}): Promise<void> {
  const payloadTempPath = tempPathFor(options.payloadPath);
  const manifestTempPath = tempPathFor(options.manifestPath);
  try {
    await options.writePayload(options.runDir, payloadTempPath);
    await writeFile(manifestTempPath, options.manifestText);
    await rename(payloadTempPath, options.payloadPath);
    try {
      await rename(manifestTempPath, options.manifestPath);
    } catch (error) {
      await rm(options.payloadPath, { force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    await rm(payloadTempPath, { force: true }).catch(() => undefined);
    await rm(manifestTempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function tempPathFor(path: string): string {
  return `${path}.${process.pid}.${randomUUID()}.tmp`;
}

/**
 * Restores an archived run's historical files verbatim without creating any
 * new run artifact. A restored run is historical: an archive must stay
 * classifiable from its own trail instead of being given synthetic state.
 */
export async function restoreArchivedRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
  /** Test seam for failure injection; production uses `writeFile`. */
  readonly writeRestoreFile?: (target: string, data: Buffer) => Promise<void>;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  if (await pathExists(runDir)) {
    throw new Error(
      `Run ${options.runId} already exists in hot storage; refusing to overwrite it.`,
    );
  }
  const manifestRead = await readArchiveManifest(options.runsRoot, options.runId);
  if (manifestRead.problem !== undefined) {
    const reason =
      manifestRead.problem.code === "unreadable"
        ? "an unreadable archive manifest"
        : `an unsupported or invalid archive manifest (${manifestRead.problem.code})`;
    throw new Error(
      `Run ${options.runId} has ${reason} and cannot be restored: ${manifestRead.problem.message}`,
    );
  }
  if (manifestRead.manifest === undefined) {
    throw new Error(`Run ${options.runId} cannot be restored: archive manifest is missing.`);
  }
  const archiveContainer = await assertSafeDirectoryChain(options.runsRoot, [
    RUNS_ARCHIVE_DIR_NAME,
  ]);
  if (archiveContainer === "missing") {
    throw new Error(`Run ${options.runId} cannot be restored: archive directory is missing.`);
  }
  const payloadPath = archivePayloadPath(options.runsRoot, options.runId);
  const manifestPath = archiveManifestPath(options.runsRoot, options.runId);
  const stagingRoot = join(options.runsRoot, RUNS_ROOT_STAGING_DIR_NAME);
  await mkdir(stagingRoot, { recursive: true });
  const stagingDir = await mkdtemp(join(stagingRoot, "restore-"));
  try {
    await extractTarGzPayload(payloadPath, stagingDir, {
      ...(options.writeRestoreFile === undefined
        ? {}
        : { writeRestoreFile: options.writeRestoreFile }),
    });
    await rename(stagingDir, runDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await rmdir(stagingRoot).catch(() => undefined);
    throw error;
  }
  await rmdir(stagingRoot).catch(() => undefined);
  await rm(payloadPath, { force: true });
  await rm(manifestPath, { force: true });
}

export function archiveManifestProblemWarning(problem: ArchiveManifestProblem): string {
  return `Warning: Could not read archived manifest ${problem.entry}: ${problem.message}`;
}

export async function readArchiveManifest(
  runsRoot: string,
  runId: string,
): Promise<ArchiveManifestReadResult> {
  const entry = archiveManifestEntryName(runId);
  const inspection = await inspectDirectoryChain(runsRoot, [RUNS_ARCHIVE_DIR_NAME]);
  if (inspection.state === "missing") {
    return {};
  }
  if (inspection.state === "unsafe") {
    return {
      problem: {
        entry,
        code: "unreadable",
        message: `archive directory is unsafe: ${inspection.message ?? inspection.path}`,
      },
    };
  }
  let text: string;
  try {
    text = await readFile(archiveManifestPath(runsRoot, runId), "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return {};
    }
    return {
      problem: {
        entry,
        code: "unreadable",
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      },
    };
  }
  return parseArchiveManifest(entry, runId, text);
}

export async function readArchiveManifests(runsRoot: string): Promise<ArchiveManifestScan> {
  const inspection = await inspectDirectoryChain(runsRoot, [RUNS_ARCHIVE_DIR_NAME]);
  if (inspection.state === "missing") {
    return { manifests: [], problems: [] };
  }
  if (inspection.state === "unsafe") {
    return {
      manifests: [],
      problems: [
        {
          entry: storageArchiveDir(runsRoot),
          code: "unreadable",
          message: `archive directory is unsafe: ${inspection.message ?? inspection.path}`,
        },
      ],
    };
  }
  let entries: Dirent[];
  try {
    entries = await readdir(storageArchiveDir(runsRoot), { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { manifests: [], problems: [] };
    }
    return {
      manifests: [],
      problems: [
        {
          entry: storageArchiveDir(runsRoot),
          code: "unreadable",
          message: `archive directory could not be read: ${errorMessage(error)}`,
        },
      ],
    };
  }
  const manifests: ArchiveManifest[] = [];
  const problems: ArchiveManifestProblem[] = [];
  const manifestEntries = entries
    .filter((entry) => entry.isFile() && isArchiveManifestEntry(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of manifestEntries) {
    const runId = archiveManifestRunIdFromEntry(entry.name);
    if (runId === undefined) {
      problems.push({
        entry: entry.name,
        code: "invalid-run-id",
        message: "archive manifest file name does not identify a run.",
      });
      continue;
    }
    let text: string;
    try {
      text = await readFile(archiveManifestPath(runsRoot, runId), "utf8");
    } catch (error) {
      problems.push({
        entry: entry.name,
        code: "unreadable",
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      });
      continue;
    }
    const parsed = parseArchiveManifest(entry.name, runId, text);
    if (parsed.problem !== undefined) {
      problems.push(parsed.problem);
    } else if (parsed.manifest !== undefined) {
      manifests.push(parsed.manifest);
    }
  }
  return { manifests, problems };
}

function archiveIneligibilityError(
  runId: string,
  assessment: StorageEligibilityAssessment,
  qualifier: "not" | "no longer",
): Error {
  if (assessment.code === "lock-live") {
    return new Error(`Run ${runId} is held by a live process and cannot be archived.`);
  }
  if (assessment.code === "pinned") {
    return new Error(`Run ${runId} is pinned and cannot be archived.`);
  }
  return new Error(
    `Run ${runId} is ${qualifier} storage-eligible and cannot be archived: ${assessment.message}`,
  );
}
