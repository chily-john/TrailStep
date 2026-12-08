// Front door for the working-agent failures family: transient spawn-failure
// classification, provider rate-limit detection, and the detail readers the
// retry decision uses. Outside importers use this module; the predicates stay
// private to the family.
export {
  detectProviderRateLimit,
  isProviderRateLimitFailure,
  type ProviderRateLimitFailureInput,
  providerRateLimitFailure,
} from "./provider-rate-limit.js";
export {
  exitCodeFromDetails,
  isTransientSpawnErrorCode,
  isTransientSpawnExitCode,
  isTransientWorkingAgentFailure,
  stderrTailFromDetails,
} from "./transient-spawn-failures.js";
