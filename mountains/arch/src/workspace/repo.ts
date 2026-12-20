/** Generic workspace layout helpers: package path lookup by tree id or package name. */
import { findRepoRoot, workspacePackagePathForId, workspacePackagePathForName } from "./root.js";

/** One repository package directory located by its workspace tree id. */
export function repoPackagePathForId(id: string): string | undefined {
  return workspacePackagePathForId(findRepoRoot(), id);
}

/** One repository package directory located by its package name. */
export function repoPackagePathForName(packageName: string): string | undefined {
  return workspacePackagePathForName(findRepoRoot(), packageName);
}
