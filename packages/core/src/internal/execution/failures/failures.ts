// Front door for the failures family: failure-shape guards, step-attempt
// failures, workflow failures, and the unexpected-failure report seam.

export { isFailureLikeError, readFailureCode } from "../../../contracts/failures/failures.js";
export type { RetryOnMode } from "../../authoring/policies/policies.js";
export { isAbortLikeError, reportUnexpectedFailure } from "./report-unexpected-failure.js";
export {
  isExplicitlyRetryable,
  isRetryableStepFailure,
  shouldRetryStepFailure,
  TRANSIENT_FAILURE_CODES,
} from "./retryable-failures.js";
export { stepExecutionFailure } from "./step-execution-failure.js";
export { workflowFailure } from "./workflow-failure.js";
