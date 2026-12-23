/** Public surface of the generic workspace-layout reader. */

export { repoPackagePathForId, repoPackagePathForName } from "./repo.js";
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
