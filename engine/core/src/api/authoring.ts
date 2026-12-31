/**
 * Public surface for the authoring owner.
 *
 * Re-exports only: the authoring public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */

export { runManagedCommand } from "../ambient-env.js";
export type {
  ManagedCommandRequest,
  ManagedCommandResult,
} from "../contracts/process/process.types.js";
export type { JsonSchemaObject } from "../internal/authoring/authoring.js";
export {
  absoluteDone,
  absoluteFail,
  defineWorkflow,
  done,
  fail,
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isDoneNode,
  isFailNode,
  isParallelNode,
  isStepNode,
  isWorkflowInvocationNode,
  jsonSchema,
  list,
  loadFragments,
  normalizeShape,
  normalizeWorkflowTags,
  parallel,
  promptSections,
  promptTemplate,
  section,
  shape,
  step,
} from "../internal/authoring/authoring.js";
export type {
  ResolveRetryPolicyOptions,
  ResolveTimeoutPolicyOptions,
  RetryOnMode,
  RetryPolicy,
  TimeoutPolicy,
} from "../internal/authoring/policies/policies.js";
export {
  resolveRetryPolicy,
  resolveTimeoutPolicy,
  validateRetryPolicy,
  validateTimeoutPolicy,
} from "../internal/authoring/policies/policies.js";
export type {
  AbsoluteDoneNode,
  AbsoluteFailNode,
  CheckWaitCallback,
  CheckWaitContext,
  CheckWaitHelpers,
  ContinuationArray,
  ContinuationResult,
  ContinuationStepConfig,
  DisplayPhase,
  DoneNode,
  DoPhase,
  FailNode,
  FluentStepFactory,
  ParallelNode,
  PostContinuation,
  PromptedStepBuilder,
  PromptOptions,
  PromptPhase,
  PromptTemplateSource,
  RunnableContinuationNode,
  StepBuilder,
  StepConfig,
  StepContextContinuation,
  StepContinuation,
  StepContinuationOutput,
  StepCwdCallback,
  StepCwdContext,
  StepCwdInput,
  StepDisplayCallback,
  StepDisplayContent,
  StepDisplayContext,
  StepDisplayLevel,
  StepDisplayObject,
  StepDisplayValue,
  StepErrorContinuation,
  StepFactory,
  StepInvocationOptions,
  StepNode,
  StepPhase,
  StepWaitContext,
  SubPromptFactory,
  SubPromptOptions,
  TerminalMessageOptions,
  WaitCallback,
  WaitCheckResult,
  WaitDefinition,
  WaitDoneResult,
  WaitInput,
  WaitOptions,
  WaitPendingInput,
  WaitPendingResult,
  WaitPhase,
  WorkflowInvocationOptions,
} from "../internal/authoring/step/step.js";
export type {
  DefinedWorkflow,
  Workflow,
  WorkflowBuilderOptions,
  WorkflowInvocationNode,
  WorkflowSkillOptions,
} from "../internal/authoring/workflow/workflow.js";
export type {
  AgentExecutionConfig,
  Failure,
  ResolvedAgentExecutionConfig,
  RetryPolicyInput,
  Schema,
  ShapeInput,
  ShapeObject,
  ShapePrimitive,
  TimeoutPolicyInput,
} from "./contracts.js";
export type {
  DeepReadonly,
  Event,
  NotifyApi,
  NotifyArtifact,
  WorkflowInputApi,
} from "./execution.js";
export {
  DEFAULT_AGENT_EXECUTION,
  Document,
  document,
  globalState,
  notify,
  projectDirectory,
  resolveAgentExecutionConfig,
  state,
  subPrompt,
  workflow,
} from "./execution.js";
