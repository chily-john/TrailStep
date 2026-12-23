import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, rename, rm, utimes } from "node:fs/promises";
import { join } from "node:path";

import {
  TRAILSTEP_TMP_ARCHIVE_DIR_NAME,
  TRAILSTEP_TMP_DIR_NAME,
  TRAILSTEP_TMP_RECLAIMED_DIR_NAME,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError } from "../../../../json/json.js";
import { writeTarGzPayload } from "../archive/archive.js";
import {
  archiveManifestProblemWarning,
  assertSafeDirectoryChain,
  assessStorageEligibility,
  ensureRealDirectoryChain,
  inspectDirectoryChain,
  readArchiveManifest,
  unsafeContainerWarning,
} from "../storage/storage.js";
import type { StorageLifecycleAction, StorageLifecyclePlanResult } from "./action.js";
import { lstatIfExists } from "./entry-age.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const ARCHIVE_SUFFIX = ".tar.gz";
const MAX_ARCHIVE_NAME_LENGTH = 160;
const TMP_SEGMENTS = [TRAILSTEP_TMP_DIR_NAME] as const;
const ARCHIVE_SEGMENTS = [TRAILSTEP_TMP_DIR_NAME, TRAILSTEP_TMP_ARCHIVE_DIR_NAME] as const;
const RECLAIMED_SEGMENTS = [TRAILSTEP_TMP_DIR_NAME, TRAILSTEP_TMP_RECLAIMED_DIR_NAME] as const;

interface TmpHotEntry {
  readonly id: string;
  readonly path: string;
  readonly reclaimed: boolean;
  readonly project: boolean;
}

interface TmpArchivedEntry {
  readonly name: string;
  readonly path: string;
  readonly mtimeMs: number;
}

interface TmpInventoryCounts {
  readonly tmpHotEntries: number;
  readonly tmpArchivedEntries: number;
  readonly reclaimedEntries: number;
}

interface TmpPlanOptions {
  readonly trailstepRoot: string;
  readonly runsRoot: string;
  readonly archiveAfterDays: number | false;
  readonly deleteAfterDays: number | false;
  readonly now: Date;
}

export async function planTmpActions(options: TmpPlanOptions): Promise<StorageLifecyclePlanResult> {
  const warnings: string[] = [];
  const tmpInspection = await inspectDirectoryChain(options.trailstepRoot, TMP_SEGMENTS);
  if (tmpInspection.state !== "ok") {
    if (tmpInspection.state === "unsafe") {
      warnings.push(unsafeContainerWarning("tmp cleanup", tmpInspection));
    }
    return { actions: [], warnings };
  }
  const archiveInspection = await inspectDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
  const reclaimedInspection = await inspectDirectoryChain(
    options.trailstepRoot,
    RECLAIMED_SEGMENTS,
  );
  if (archiveInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("tmp archive cleanup", archiveInspection));
  }
  if (reclaimedInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("reclaimed tmp cleanup", reclaimedInspection));
  }
  const canUseArchive = archiveInspection.state !== "unsafe";
  const hot = await listHotTmpEntries(options.trailstepRoot, reclaimedInspection.state === "ok");
  const archived = canUseArchive
    ? await listTmpArchivedEntries(options.trailstepRoot)
    : { entries: [], warnings: [] };
  const actions: StorageLifecycleAction[] = [];
  warnings.push(...hot.warnings, ...archived.warnings);
  const nowMs = options.now.getTime();

  for (const entry of hot.entries) {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(entry.path);
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        warnings.push(`Warning: could not inspect tmp entry ${entry.id}: ${errorMessage(error)}`);
      }
      continue;
    }
    if (!entry.reclaimed && !entry.project) {
      const owner = await assessRunOwnedTmpEntry(entry.id, options.runsRoot);
      if (owner.warning !== undefined) {
        warnings.push(owner.warning);
      }
      if (owner.skip) {
        continue;
      }
    }
    const ageDays = (nowMs - stats.mtimeMs) / DAY_MS;
    const label = entry.reclaimed ? `reclaimed tmp entry ${entry.id}` : `tmp entry ${entry.id}`;
    if (options.deleteAfterDays !== false && ageDays >= options.deleteAfterDays) {
      actions.push({
        action: "tmp-delete-hot",
        target: entry.id,
        path: entry.path,
        reason: `${label} is ${Math.floor(ageDays)}d old (deleteAfterDays=${options.deleteAfterDays})`,
      });
    } else if (
      canUseArchive &&
      options.archiveAfterDays !== false &&
      ageDays >= options.archiveAfterDays
    ) {
      actions.push({
        action: "tmp-archive",
        target: entry.id,
        path: entry.path,
        reason: `${label} is ${Math.floor(ageDays)}d old (archiveAfterDays=${options.archiveAfterDays})`,
      });
    }
  }

  if (options.deleteAfterDays !== false) {
    for (const entry of archived.entries) {
      const ageDays = (nowMs - entry.mtimeMs) / DAY_MS;
      if (ageDays >= options.deleteAfterDays) {
        actions.push({
          action: "tmp-delete-archive",
          target: entry.name,
          path: entry.path,
          reason: `archived tmp entry is ${Math.floor(ageDays)}d old (deleteAfterDays=${options.deleteAfterDays})`,
        });
      }
    }
  }

  return { actions, warnings };
}

export async function countTmpInventory(options: {
  readonly trailstepRoot: string;
}): Promise<TmpInventoryCounts> {
  const zeros: TmpInventoryCounts = {
    tmpHotEntries: 0,
    tmpArchivedEntries: 0,
    reclaimedEntries: 0,
  };
  const tmpInspection = await inspectDirectoryChain(options.trailstepRoot, TMP_SEGMENTS);
  if (tmpInspection.state !== "ok") {
    return zeros;
  }
  const archiveInspection = await inspectDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
  const reclaimedInspection = await inspectDirectoryChain(
    options.trailstepRoot,
    RECLAIMED_SEGMENTS,
  );
  const hot = await listHotTmpEntries(options.trailstepRoot, reclaimedInspection.state === "ok");
  const archived =
    archiveInspection.state === "ok"
      ? await listTmpArchivedEntries(options.trailstepRoot)
      : { entries: [], warnings: [] };
  return {
    tmpHotEntries: hot.entries.filter((entry) => !entry.reclaimed).length,
    tmpArchivedEntries: archived.entries.length,
    reclaimedEntries: hot.entries.filter((entry) => entry.reclaimed).length,
  };
}

export function tmpArchiveFileName(entryId: string): string {
  const encoded = entryId.replace(
    /[^A-Za-z0-9._-]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
  if (encoded.length <= MAX_ARCHIVE_NAME_LENGTH) {
    return `${encoded}${ARCHIVE_SUFFIX}`;
  }
  const hash = createHash("sha256").update(entryId).digest("hex").slice(0, 16);
  return `${encoded.slice(0, MAX_ARCHIVE_NAME_LENGTH)}-${hash}${ARCHIVE_SUFFIX}`;
}

export async function applyTmpArchiveAction(
  action: StorageLifecycleAction,
  options: { readonly trailstepRoot: string; readonly runsRoot: string },
): Promise<void> {
  const sourceGuard = await assertSafeDirectoryChain(
    options.trailstepRoot,
    tmpSourceSegments(action.target),
  );
  if (sourceGuard === "missing") {
    throw new Error(`Tmp entry ${action.target} no longer exists.`);
  }
  await assertTmpEntryOwnerSafe(action.target, options.runsRoot);
  const sourceStats = await lstat(action.path);
  if (!sourceStats.isDirectory() || sourceStats.isSymbolicLink()) {
    throw new Error(`Tmp entry ${action.target} is not an archivable directory.`);
  }
  await ensureRealDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
  const archiveDir = join(options.trailstepRoot, ...ARCHIVE_SEGMENTS);
  const destination = await uniqueArchivePath(archiveDir, tmpArchiveFileName(action.target));
  const tempPath = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const beforeWrite = await inspectDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
    if (beforeWrite.state !== "ok") {
      throw new Error(
        `Refusing tmp archive write through unsafe container: ${beforeWrite.message ?? beforeWrite.path}`,
      );
    }
    await writeTarGzPayload(action.path, tempPath);
    const beforeRename = await inspectDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
    if (beforeRename.state !== "ok") {
      throw new Error(
        `Refusing tmp archive rename through unsafe container: ${beforeRename.message ?? beforeRename.path}`,
      );
    }
    await rename(tempPath, destination);
    const sourceTime = new Date(sourceStats.mtimeMs);
    await utimes(destination, sourceTime, sourceTime);
    await rm(action.path, { recursive: true, force: true });
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    await rm(destination, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function applyTmpDeleteHotAction(
  action: StorageLifecycleAction,
  options: { readonly trailstepRoot: string; readonly runsRoot: string },
): Promise<void> {
  const sourceGuard = await assertSafeDirectoryChain(
    options.trailstepRoot,
    tmpSourceSegments(action.target),
  );
  if (sourceGuard === "missing") {
    return;
  }
  await assertTmpEntryOwnerSafe(action.target, options.runsRoot);
  await rm(action.path, { recursive: true, force: true });
}

export async function applyTmpDeleteArchiveAction(
  action: StorageLifecycleAction,
  options: { readonly trailstepRoot: string },
): Promise<void> {
  const archiveGuard = await assertSafeDirectoryChain(options.trailstepRoot, ARCHIVE_SEGMENTS);
  if (archiveGuard === "missing") {
    return;
  }
  await rm(action.path, { force: true });
}

function tmpSourceSegments(target: string): readonly string[] {
  if (target.startsWith(`${TRAILSTEP_TMP_RECLAIMED_DIR_NAME}/`)) {
    return RECLAIMED_SEGMENTS;
  }
  return TMP_SEGMENTS;
}

async function assertTmpEntryOwnerSafe(target: string, runsRoot: string): Promise<void> {
  if (target === "project" || target.startsWith(`${TRAILSTEP_TMP_RECLAIMED_DIR_NAME}/`)) {
    return;
  }
  const owner = await assessRunOwnedTmpEntry(target, runsRoot);
  if (owner.skip) {
    throw new Error(
      `Tmp entry ${target} is no longer safe to sweep: ${owner.reason ?? "run ownership is protected"}.`,
    );
  }
}

async function uniqueArchivePath(archiveDir: string, fileName: string): Promise<string> {
  const base = fileName.slice(0, -ARCHIVE_SUFFIX.length);
  let candidate = join(archiveDir, fileName);
  let suffix = 1;
  while (await lstatIfExists(candidate)) {
    candidate = join(archiveDir, `${base}-${suffix}${ARCHIVE_SUFFIX}`);
    suffix += 1;
  }
  return candidate;
}

async function listHotTmpEntries(
  trailstepRoot: string,
  includeReclaimed: boolean,
): Promise<{ readonly entries: readonly TmpHotEntry[]; readonly warnings: readonly string[] }> {
  const tmpDir = join(trailstepRoot, ...TMP_SEGMENTS);
  const entries: TmpHotEntry[] = [];
  const warnings: string[] = [];
  let names: string[];
  try {
    names = await readdir(tmpDir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { entries, warnings };
    }
    warnings.push(`Warning: could not read tmp directory ${tmpDir}: ${errorMessage(error)}`);
    return { entries, warnings };
  }

  for (const name of names.sort()) {
    if (name === TRAILSTEP_TMP_ARCHIVE_DIR_NAME) {
      continue;
    }
    const entryPath = join(tmpDir, name);
    if (name === TRAILSTEP_TMP_RECLAIMED_DIR_NAME) {
      if (!includeReclaimed) {
        continue;
      }
      let stats: Awaited<ReturnType<typeof lstat>>;
      try {
        stats = await lstat(entryPath);
      } catch (error) {
        if (!(isNodeError(error) && error.code === "ENOENT")) {
          warnings.push(
            `Warning: could not inspect reclaimed tmp directory: ${errorMessage(error)}`,
          );
        }
        continue;
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        continue;
      }
      let reclaimedNames: string[];
      try {
        reclaimedNames = await readdir(entryPath);
      } catch (error) {
        warnings.push(`Warning: could not read reclaimed tmp directory: ${errorMessage(error)}`);
        continue;
      }
      for (const reclaimedName of reclaimedNames.sort()) {
        entries.push({
          id: `${TRAILSTEP_TMP_RECLAIMED_DIR_NAME}/${reclaimedName}`,
          path: join(entryPath, reclaimedName),
          reclaimed: true,
          project: false,
        });
      }
      continue;
    }
    entries.push({
      id: name,
      path: entryPath,
      reclaimed: false,
      project: name === "project",
    });
  }
  return { entries, warnings };
}

async function listTmpArchivedEntries(trailstepRoot: string): Promise<{
  readonly entries: readonly TmpArchivedEntry[];
  readonly warnings: readonly string[];
}> {
  const entries: TmpArchivedEntry[] = [];
  const warnings: string[] = [];
  const archiveDir = join(trailstepRoot, ...ARCHIVE_SEGMENTS);
  let names: string[];
  try {
    names = await readdir(archiveDir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { entries, warnings };
    }
    warnings.push(`Warning: could not read tmp archive directory: ${errorMessage(error)}`);
    return { entries, warnings };
  }
  for (const name of names.sort()) {
    if (!name.endsWith(ARCHIVE_SUFFIX)) {
      continue;
    }
    const path = join(archiveDir, name);
    try {
      const stats = await lstat(path);
      if (!stats.isFile() || stats.isSymbolicLink()) {
        continue;
      }
      entries.push({ name, path, mtimeMs: stats.mtimeMs });
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        warnings.push(
          `Warning: could not inspect archived tmp entry ${name}: ${errorMessage(error)}`,
        );
      }
    }
  }
  return { entries, warnings };
}

async function assessRunOwnedTmpEntry(
  runId: string,
  runsRoot: string,
): Promise<{ readonly skip: boolean; readonly reason?: string; readonly warning?: string }> {
  const manifestRead = await readArchiveManifest(runsRoot, runId);
  if (manifestRead.manifest?.pinned === true) {
    return { skip: true, reason: "run is pinned" };
  }
  if (manifestRead.problem !== undefined) {
    return {
      skip: true,
      reason: "archive manifest could not be read",
      warning: archiveManifestProblemWarning(manifestRead.problem),
    };
  }

  const runDir = join(runsRoot, runId);
  if (!(await lstatIfExists(runDir))) {
    return { skip: false };
  }
  const assessment = await assessStorageEligibility({ runDir });
  if (!assessment.eligible) {
    return { skip: true, reason: assessment.message };
  }
  return { skip: false };
}
