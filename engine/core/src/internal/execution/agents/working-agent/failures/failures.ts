// Front door for the working-agent failures family: transient spawn-failure
// classification, provider rate-limit detection, and the detail readers the
// retry decision uses. Outside importers use this module; the predicates stay
// private to the family.
export {
  detectProviderRateLimit,
  isProviderRateLimitFailure,
  providerRateLimitFailure,
} from "./provider-rate-limit.js";
export {
  exitCodeFromDetails,
  isTransientFormatPhaseFailure,
  isTransientSpawnExitCode,
  isTransientWorkingAgentFailure,
  spawnErrorCodeFromError,
  stderrTailFromDetails,
  workingAgentAbortError,
} from "./transient-spawn-failures.js";
