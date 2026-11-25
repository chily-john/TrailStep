// Front door for the retry replay family: failure classification, recorded
// attempt history, retry replay, unresolved-failure lookup, and spawn retry
// policy. Step retry/timeout policy shapes live in `authoring/policies`.
export type { LatestUnresolvedFailure } from "../../runs/summaries/summaries.js";
export { selectLatestUnresolvedFailure } from "../../runs/summaries/summaries.js";
export { replayToRetryFailure } from "./replay-to-retry-failure.js";
export {
  isExplicitlyRetryable,
  isRetryableStepFailure,
  shouldRetryStepFailure,
  TRANSIENT_FAILURE_CODES,
} from "./retryable-failures.js";
export type {
  ResolveSpawnRetryPolicyOptions,
  SpawnRetryPolicy,
  SpawnRetryPolicyInput,
} from "./spawn-retry-policy.js";
export {
  BUILT_IN_SPAWN_RETRY_POLICY,
  resolveSpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "./spawn-retry-policy.js";
export type { RecordedStepAttempts } from "./step-attempt-history.js";
export { readRecordedStepAttempts } from "./step-attempt-history.js";
