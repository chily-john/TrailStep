/**
 * Front door for the provider-manifest family.
 *
 * Importers outside `providers/` use this module; the split implementation
 * modules below it stay private to the family. Manifest and registration
 * *shapes* are rank-0 contracts (`contracts/agents/agents.types.js`); this
 * family owns their parsing, the closed model-discovery vocabulary the CLI can
 * interpret, and hygiene argv rendering.
 */

export {
  buildProviderHygieneArgs,
  parseTrailStepProviderManifest,
  parseTrailStepProviderRegistrations,
} from "./manifest.js";
export {
  parseOptionalStringArray,
  parseOptionalStringRecord,
  THINKING_LEVELS,
  throwValidationFailure,
} from "./manifest.parse-utils.js";
export type {
  ProviderModelDiscoveryOutputParser,
  ProviderModelDiscoverySpec,
} from "./model-discovery.js";
