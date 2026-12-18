/**
 * Public surface of the repository-shape checks and workspace layout.
 *
 * The checks in this folder assert the workspace contract: canonical package
 * tsconfigs, export surfaces, preinstall scripts, lint entry points, and Turbo
 * cache inputs. `root.ts` owns the repo-root lookup and the single
 * workspace-layout reader (package roots, patterns, exports); this door is
 * what non-test callers import, including the golden engine test, the ratchet
 * and the inventory script's sibling test.
 */

import { findRepoRoot, workspacePackagePathForId, workspacePackagePathForName } from "./root.js";

export {
  type DiscoveredProjectRoots,
  discoverProjectRoots,
  findRepoRoot,
  readWorkspacePatterns,
  type UnavailableRoot,
  type WorkspacePackage,
  workspacePackageDirectories,
  workspacePackagePathForId,
  workspacePackagePathForName,
} from "./root.js";

/** One repository package directory located by its workspace tree id. */
export function repoPackagePathForId(id: string): string | undefined {
  return workspacePackagePathForId(findRepoRoot(), id);
}

/** One repository package directory located by its package name. */
export function repoPackagePathForName(packageName: string): string | undefined {
  return workspacePackagePathForName(findRepoRoot(), packageName);
}
