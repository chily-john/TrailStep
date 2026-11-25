// Front door for the working-agent manifest-provider target family: the
// two-phase manifest provider runner plus the argv, prompt, spawn, output, and
// usage-file phases it composes. Outside importers use this module.
export {
  defaultManifestWorkingArgs,
  optionalNonEmptyString,
} from "./manifest-working-args.js";
export { writeCapturedStdoutOutput } from "./manifest-working-output.js";
export {
  writeFormatPhasePrompt,
  writeWorkPhasePrompt,
} from "./manifest-working-prompts.js";
export {
  outputFileSize,
  readPhase1Tail,
  spawnFormatWithTransientRetry,
  spawnManifestPhase,
  tailString,
  writePhaseUsageFile,
} from "./manifest-working-spawn.js";
export { runTwoPhaseManifestWorking } from "./manifest-working-two-phase.js";
export { runManifestWorkingProvider } from "./run-manifest-working-provider.js";
