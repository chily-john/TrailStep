import { mkdir, readdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  isTrailstepRegisteredTopLevelEntry,
  TRAILSTEP_TMP_DIR_NAME,
  TRAILSTEP_TMP_RECLAIMED_DIR_NAME,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError } from "../../../../json/json.js";
import type { StorageLifecycleAction, StorageLifecyclePlanResult } from "./action.js";
import { lstatIfExists, newestEntryMtimeMs } from "./entry-age.js";

const STRAY_RECLAIM_GRACE_MS = 60 * 60 * 1000;

export async function planReclaimActions(options: {
  readonly trailstepRoot: string;
  readonly now: Date;
}): Promise<StorageLifecyclePlanResult> {
  const actions: StorageLifecycleAction[] = [];
  const warnings: string[] = [];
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

export async function applyReclaimAction(action: StorageLifecycleAction): Promise<void> {
  const destinationPath = action.destinationPath;
  if (destinationPath === undefined) {
    throw new Error(`Reclaim action for ${action.target} has no destination path.`);
  }
  if (!(await lstatIfExists(action.path))) {
    throw new Error(`Stray TrailStep entry ${action.target} no longer exists.`);
  }
  await mkdir(dirname(destinationPath), { recursive: true });
  if (await lstatIfExists(destinationPath)) {
    throw new Error(`Reclaim destination already exists: ${destinationPath}`);
  }
  await rename(action.path, destinationPath);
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
