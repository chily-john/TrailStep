// Front door for resolving what `trailstep add <source>` actually points at:
// installing/reusing packages and turning bundles or direct files into
// registry targets. The registration plan consumes these results.
export {
  attachPackageMetadataToRegistryTargets,
  prepareAddSource,
  readExistingInstalledNpmWorkflowPackage,
  reportPackageAddInstallCleanup,
  validateAndBuildRegistryTargets,
} from "./add-source-resolution.js";
export type { AddRegistryTarget, PreparedAddSource } from "./source.types.js";
