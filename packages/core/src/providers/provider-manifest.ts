/**
 * Provider manifest public surface.
 *
 * The implementation is split into focused modules in this directory:
 * - `provider-manifest.parse.ts` — manifest validation/parsing.
 * - `provider-manifest.registration.ts` — provider registration resolution.
 * - `provider-hygiene-args.ts` — provider hygiene argv adapters.
 *
 * Manifest and registration shapes are rank-0 contracts and live in
 * `contracts/agents/provider-manifest.types.ts`; this module keeps the
 * historical value import path working.
 */
export { buildProviderHygieneArgs } from "./provider-hygiene-args.js";
export { parseTrailStepProviderManifest } from "./provider-manifest.parse.js";
export { parseTrailStepProviderRegistrations } from "./provider-manifest.registration.js";
