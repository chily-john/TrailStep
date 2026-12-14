// Front door for the working-agent manifest-provider target family.
//
// The door is exactly the one name outside importers take from it: the target
// runner. The argv, prompt, spawn, output, and usage-file phases it composes
// are family-private - `run-manifest-working-provider.ts` and
// `manifest-working-two-phase.ts` name their sibling modules directly - so
// re-exporting them here would only be a second, unused path to the same
// symbol.
export { runManifestWorkingProvider } from "./run-manifest-working-provider.js";
