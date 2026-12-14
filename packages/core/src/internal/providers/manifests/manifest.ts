/**
 * Provider manifest public surface.
 *
 * The implementation is split into focused modules in this directory:
 * - `manifest.parse.ts` — manifest validation/parsing.
 * - `manifest.registration.ts` — provider registration resolution.
 * - `hygiene-args.ts` — provider hygiene argv adapters.
 * - `model-discovery.ts` — the closed model-discovery vocabulary the CLI reads.
 *
 * Manifest and registration shapes are rank-0 contracts and live in
 * `contracts/agents/provider-manifest.types.ts`; this module keeps the
 * historical value import path working.
 */
export { buildProviderHygieneArgs } from "./hygiene-args.js";
export { parseTrailStepProviderManifest } from "./manifest.parse.js";
export { parseTrailStepProviderRegistrations } from "./manifest.registration.js";
