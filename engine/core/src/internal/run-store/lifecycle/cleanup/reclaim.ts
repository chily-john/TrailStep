import { lstat, mkdir, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  isTrailstepRegisteredTopLevelEntry,
  TRAILSTEP_TMP_DIR_NAME,
  TRAILSTEP_TMP_RECLAIMED_DIR_NAME,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError } from "../../../../json/json.js";
import {
  assertSafeDirectoryChain,
  ensureRealDirectoryChain,
  inspectDirectoryChain,
  unsafeContainerWarning,
} from "../storage/storage.js";
import type { StorageLifecycleAction, StorageLifecyclePlanResult } from "./action.js";
import { lstatIfExists, newestEntryMtimeMs } from "./entry-age.js";

const STRAY_RECLAIM_GRACE_MS = 60 * 60 * 1000;
const TMP_SEGMENTS = [TRAILSTEP_TMP_DIR_NAME] as const;
const RECLAIMED_SEGMENTS = [TRAILSTEP_TMP_DIR_NAME, TRAILSTEP_TMP_RECLAIMED_DIR_NAME] as const;

export async function planReclaimActions(options: {
  readonly trailstepRoot: string;
  readonly now: Date;
}): Promise<StorageLifecyclePlanResult> {
  const actions: StorageLifecycleAction[] = [];
  const warnings: string[] = [];
  const rootInspection = await inspectDirectoryChain(options.trailstepRoot, []);
  if (rootInspection.state === "missing") {
    return { actions, warnings };
  }
  if (rootInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("stray reclaim", rootInspection));
    return { actions, warnings };
  }
  const tmpInspection = await inspectDirectoryChain(options.trailstepRoot, TMP_SEGMENTS);
  if (tmpInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("stray reclaim destination", tmpInspection));
    return { actions, warnings };
  }
  const reclaimedInspection = await inspectDirectoryChain(
    options.trailstepRoot,
    RECLAIMED_SEGMENTS,
  );
  if (reclaimedInspection.state === "unsafe") {
    warnings.push(unsafeContainerWarning("stray reclaim destination", reclaimedInspection));
    return { actions, warnings };
  }
  let names: string[];
  try {
    names = await readdir(options.trailstepRoot);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { actions, warnings };
    }
    warnings.push(
      `Warning: could not read TrailStep root ${options.trailstepRoot}: ${errorMessage(error)}`,
    );
    return { actions, warnings };
  }

  const nowMs = options.now.getTime();
  const claimedDestinations = new Set<string>();
  for (const name of names.sort()) {
    if (isTrailstepRegisteredTopLevelEntry(name)) {
      continue;
    }
    const sourcePath = join(options.trailstepRoot, name);
    let newestMs: number;
    try {
      newestMs = await newestEntryMtimeMs(sourcePath);
    } catch (error) {
      warnings.push(
        `Warning: could not inspect stray TrailStep entry ${name}: ${errorMessage(error)}`,
      );
      continue;
    }
    if (nowMs - newestMs <= STRAY_RECLAIM_GRACE_MS) {
      continue;
    }
    const destinationPath = await uniqueReclaimDestination(
      options.trailstepRoot,
      options.now,
      name,
      claimedDestinations,
    );
    claimedDestinations.add(destinationPath);
    const ageHours = Math.floor((nowMs - newestMs) / (60 * 60 * 1000));
    actions.push({
      action: "reclaim",
      target: name,
      path: sourcePath,
      destinationPath,
      reason: `unregistered TrailStep entry is ${ageHours}h old (grace 1h)`,
    });
  }
  return { actions, warnings };
}

export async function applyReclaimAction(
  action: StorageLifecycleAction,
  options: { readonly trailstepRoot: string },
): Promise<void> {
  const destinationPath = action.destinationPath;
  if (destinationPath === undefined) {
    throw new Error(`Reclaim action for ${action.target} has no destination path.`);
  }
  if (!(await lstatIfExists(action.path))) {
    throw new Error(`Stray TrailStep entry ${action.target} no longer exists.`);
  }
  const rootInspection = await assertSafeDirectoryChain(options.trailstepRoot, []);
  if (rootInspection !== "ok") {
    throw new Error(`TrailStep root ${options.trailstepRoot} is missing.`);
  }
  const sourceStats = await lstat(action.path);
  await ensureRealDirectoryChain(options.trailstepRoot, RECLAIMED_SEGMENTS);
  await moveReclaimWithoutOverwrite(action.path, destinationPath, sourceStats);
}

async function moveReclaimWithoutOverwrite(
  sourcePath: string,
  destinationPath: string,
  sourceStats: Awaited<ReturnType<typeof lstat>>,
): Promise<void> {
  let attempt = 0;
  while (attempt < 100) {
    const candidate = attempt === 0 ? destinationPath : `${destinationPath}-${attempt + 1}`;
    if (!(await lstatIfExists(candidate))) {
      let reserved = false;
      try {
        await reserveReclaimDestination(candidate, sourceStats);
        reserved = true;
      } catch (error) {
        if (isNodeError(error) && (error.code === "EEXIST" || error.code === "ENOTEMPTY")) {
          attempt += 1;
          continue;
        }
        throw error;
      }
      if (reserved) {
        try {
          await rename(sourcePath, candidate);
          return;
        } catch (error) {
          await releaseReclaimReservation(candidate, sourceStats).catch(() => undefined);
          if (
            isNodeError(error) &&
            (error.code === "EEXIST" || error.code === "ENOTEMPTY" || error.code === "EISDIR")
          ) {
            attempt += 1;
            continue;
          }
          throw error;
        }
      }
    }
    attempt += 1;
  }
  throw new Error(`Could not find a collision-free reclaim destination for ${sourcePath}.`);
}

async function reserveReclaimDestination(
  candidate: string,
  sourceStats: Awaited<ReturnType<typeof lstat>>,
): Promise<void> {
  if (sourceStats.isDirectory() && !sourceStats.isSymbolicLink()) {
    await mkdir(candidate);
    return;
  }
  await writeFile(candidate, "", { flag: "wx" });
}

async function releaseReclaimReservation(
  candidate: string,
  sourceStats: Awaited<ReturnType<typeof lstat>>,
): Promise<void> {
  if (sourceStats.isDirectory() && !sourceStats.isSymbolicLink()) {
    await rmdir(candidate);
    return;
  }
  await rm(candidate, { force: true });
}

async function uniqueReclaimDestination(
  trailstepRoot: string,
  now: Date,
  name: string,
  claimed: ReadonlySet<string>,
): Promise<string> {
  const reclaimedDir = join(
    trailstepRoot,
    TRAILSTEP_TMP_DIR_NAME,
    TRAILSTEP_TMP_RECLAIMED_DIR_NAME,
  );
  const timestamp = formatReclaimTimestamp(now);
  const base = `${timestamp}-${name}`;
  let candidate = join(reclaimedDir, base);
  let suffix = 2;
  while (claimed.has(candidate) || (await lstatIfExists(candidate))) {
    candidate = join(reclaimedDir, `${base}-${suffix}`);
    suffix += 1;
  }
  return candidate;
}

function formatReclaimTimestamp(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z");
}
