// Front door for provider packages: reading their manifests and stored
// registration metadata, resolving/installing them, and checking their binary.
export { resolveProviderBinary } from "./binary.js";
export type {
  ProviderManifestWithStoredMetadata,
  ProviderReferrer,
  TrailStepProviderRegistration,
} from "./provider-package.types.js";
export {
  formatProviderSource,
  readRegistration,
  requiredEnvironmentVariables,
} from "./registration.js";
export {
  inspectInstalledProviderPackage,
  loadProviderDefinition,
  localSourceExists,
  prepareProviderForAdd,
} from "./resolve.js";
