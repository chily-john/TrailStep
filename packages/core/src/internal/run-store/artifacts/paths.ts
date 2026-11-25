import { join } from "node:path";

import { TRAILSTEP_DIR_NAME } from "../../../contracts/trailstep/trailstep.js";

export { TRAILSTEP_DIR_NAME };

export function defaultRunsRoot(cwd: string): string {
  return join(cwd, TRAILSTEP_DIR_NAME, "runs");
}

/**
 * How old a staging directory must be before a later run creation removes it.
 * A live creation writes its track and renames within milliseconds, so one day
 * is unambiguously stale and can never race a healthy creator.
 */
export const STALE_RUN_STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function runStatePath(runDir: string): string {
  return join(runDir, "state.json");
}

export function globalStatePath(runDir: string): string {
  return join(runDir, "global-state.json");
}

export function branchStatePath(runDir: string, branchId: string): string {
  return join(runDir, "branches", `${branchId}.state.json`);
}
