// Front door for the continuation family: dispatch a continuation node and
// resolve a step's output schema.
export { resolveStepOutputSchema } from "./resolve-step-output-schema/resolve-step-output-schema.js";
export type {
  ContinuationPostHandler,
  ResumeWaitOptions,
  RunContinuationResult,
  SplitPostStage,
  StepPostContinuations,
  WaitingWait,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "./run-continuation/run-continuation.js";
export {
  claimWaitId,
  errorMessage,
  failureFromError,
  forwardRuntimeOptions,
  frameInvocationContext,
  invocationContextForWorkflow,
  rootInvocationContextForWorkflow,
  runContinuation,
  type StepPhaseDoAction,
  type StepPhasePromptAction,
  type StepPhaseWaitAction,
  type StepPhaseWalkOptions,
  type StepPhaseWalkResult,
  splitPostContinuations,
  splitPostStagesForContinuation,
  waitPhaseMatchesId,
  walkStepPhases,
  withWaitsDoContext,
} from "./run-continuation/run-continuation.js";
