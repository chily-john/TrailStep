/**
 * Front door for the provider-manifest family.
 *
 * Importers outside `providers/` use this module; the split implementation
 * modules below it stay private to the family. Manifest and registration
 * *shapes* are rank-0 contracts (`contracts/agents/agents.types.js`); this
 * family owns their parsing and hygiene argv rendering.
 */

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
