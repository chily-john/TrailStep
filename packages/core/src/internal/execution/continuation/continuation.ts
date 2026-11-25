// Front door for the continuation family: dispatch a continuation node, resolve
// a step's output schema, and derive continuation branch identities.
export { branchIdBaseForNode } from "./branch-identity.js";
export { resolveStepOutputSchema } from "./resolve-step-output-schema/resolve-step-output-schema.js";
export type {
  ResumedWaitDetails,
  ResumeWaitOptions,
  RunContinuationOptions,
  RunContinuationResult,
  WaitingWait,
} from "./run-continuation/run-continuation.js";
export { runContinuation } from "./run-continuation/run-continuation.js";
