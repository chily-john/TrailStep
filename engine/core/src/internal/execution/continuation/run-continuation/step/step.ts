// Front door for the step flow: one step attempt and the continuation shapes it
// needs. The phase loop and its control/cwd/display helpers own their own
// `step-phases` folder; the sibling wait flow stays outside this module.
export { runStepAttempt, type StepAttemptOutcome } from "./attempt.js";
export {
  continuationFailure,
  errorMessage,
  exhaustedStepAttemptFailure,
  failureFromError,
} from "./failures.js";
export { shapeContinuationNode } from "./result-shaping.js";
export type {
  ContinuationPostHandler,
  ResumeWaitOptions,
  RunContinuationOptions,
  RunContinuationResult,
  StepPostContinuations,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "./step.types.js";
export {
  type StepPhaseDoAction,
  type StepPhasePromptAction,
  type StepPhaseWaitAction,
  type StepPhaseWalkOptions,
  type StepPhaseWalkResult,
  walkStepPhases,
  withWaitsDoContext,
} from "./step-phases/step-phases.js";
