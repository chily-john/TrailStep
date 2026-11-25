/**
 * Front door for the provider-manifest family.
 *
 * Importers outside `providers/` use this module; the split implementation
 * modules below it stay private to the family.
 */

export type {
  ProviderHygieneArgs,
  TrailStepProviderEnvironmentManifest,
  TrailStepProviderFollowUpManifest,
  TrailStepProviderHygieneCapability,
  TrailStepProviderHygieneManifest,
  TrailStepProviderInteractiveManifest,
  TrailStepProviderManifest,
  TrailStepProviderModelDiscoveryManifest,
  TrailStepProviderModelManifest,
  TrailStepProviderOutputManifest,
  TrailStepProviderOutputParsingManifest,
  TrailStepProviderOutputStyle,
  TrailStepProviderPackageDefinition,
  TrailStepProviderPromptFileReferenceStyle,
  TrailStepProviderPromptManifest,
  TrailStepProviderRegistration,
  TrailStepProviderSource,
  TrailStepProviderThinkingManifest,
  TrailStepProviderWorkingManifest,
} from "./provider-manifest.js";
export {
  buildProviderHygieneArgs,
  parseTrailStepProviderManifest,
  parseTrailStepProviderRegistrations,
} from "./provider-manifest.js";
export {
  parseOptionalStringArray,
  parseOptionalStringRecord,
  throwValidationFailure,
} from "./provider-manifest.parse-utils.js";
export { TRAILSTEP_DIR_NAME } from "./trailstep-dir.js";
