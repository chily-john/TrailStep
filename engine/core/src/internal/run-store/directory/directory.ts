// Front door for the run directory family: runs-root resolution and run
// name/path resolution.

export type {
  ProjectScope,
  ProjectScopeRunsRootSource,
  ResolveProjectScopeOptions,
} from "./project-scope.js";
export { resolveProjectScope, TRAILSTEP_PROJECT_ROOT_ENV } from "./project-scope.js";
export {
  hasEventsFile,
  isPathLike,
  type ResolvedRunDirectory,
  type ResolvedRunDirectoryKind,
  type ResolveRunDirectoryOptions,
  type RunDirectoryContext,
  type RunNotFoundContext,
  readEventsForRun,
  resolveConfiguredRunsRoot,
  resolveRunDirectory,
  resolveRunsRoot,
  TRAILSTEP_RUNS_ROOT_ENV,
} from "./run-directory.js";
