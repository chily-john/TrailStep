// Front door for provider packages: reading their manifests and stored
// registration metadata, resolving/installing them, and checking their binary.
export { resolveProviderBinary } from "./binary.js";
export type {
  ProviderReferrer,
  TrailStepProviderManifest,
  TrailStepProviderRegistration,
} from "./provider-package.types.js";
export {
  formatProviderSource,
  readRegistration,
  requiredEnvironmentVariables,
} from "./registration.js";
export {
  discardProviderPackageInstallSnapshot,
  inspectInstalledProviderPackage,
  loadProviderDefinition,
  localSourceExists,
  prepareProviderForAdd,
  reportProviderPackageInstallCleanup,
} from "./resolve.js";
