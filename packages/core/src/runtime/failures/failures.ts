// Front door for the failures family: failure-shape guards, step-attempt
// failures, workflow failures, and the unexpected-failure report seam.

export type { RetryOnMode } from "../../internal/authoring/policies/policies.js";
export { isFailureLikeError, readFailureCode } from "../../contracts/failures/failures.js";
export { isAbortLikeError, reportUnexpectedFailure } from "./report-unexpected-failure.js";
export {
  isExplicitlyRetryable,
  isRetryableStepFailure,
  shouldRetryStepFailure,
  TRANSIENT_FAILURE_CODES,
} from "./retryable-failures.js";
export { stepExecutionFailure } from "./step-execution-failure.js";
export { workflowFailure } from "./workflow-failure.js";
