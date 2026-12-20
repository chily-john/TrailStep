// Front door for listing provider registrations and for the config writes
// that add/remove/migrate them. Provider package shapes and loading live
// behind the package leaf's own door.
export {
  addProvider,
  migrateProviders,
  parseScope,
  providerRegistrationHasHooks,
  removeProvider,
  resolveScope,
  writeProviderHookTrustWarning,
} from "./providers-config.js";
export { inspectProvider, listProviders, showProvider } from "./providers-listing.js";
