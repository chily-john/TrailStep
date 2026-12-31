/**
 * Public surface for the execution owner.
 *
 * Re-exports only: the execution public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */

export type { Event } from "../contracts/events/events.types.js";
export type {
  InteractiveProcessRequest,
  InteractiveProcessResult,
  InteractiveProcessRunner,
  ManagedCommandRequest,
  ManagedCommandResult,
  WorkingAgentProcessRequest,
  WorkingAgentProcessResult,
  WorkingAgentProcessRunner,
} from "../contracts/process/process.types.js";
export { coerceScalarStrings } from "../internal/authoring/shape/shape.js";
export type {
  LaunchInteractiveAgentTargetOptions,
  LaunchInteractiveAgentTargetResult,
} from "../internal/execution/agents/agent-process/agent-process.js";
export {
  launchInteractiveAgentTarget,
  runManagedCommand,
} from "../internal/execution/agents/agent-process/agent-process.js";
export {
  isTransientSpawnExitCode,
  isTransientWorkingAgentFailure,
} from "../internal/execution/agents/working-agent/failures/failures.js";
export type {
  AgentHeartbeat,
  StartAgentHeartbeatOptions,
} from "../internal/execution/agents/working-agent/working-agent.js";
export { startAgentHeartbeat } from "../internal/execution/agents/working-agent/working-agent.js";
export type {
  DeepReadonly,
  NotifyApi,
  NotifyArtifact,
  WorkflowInputApi,
} from "../internal/execution/built-in-steps/built-in-steps.js";
export {
  Document,
  document,
  globalState,
  notify,
  projectDirectory,
  state,
  workflow,
} from "../internal/execution/built-in-steps/built-in-steps.js";
export type { CancellationMarker } from "../internal/execution/cancellation/cancellation.js";
export {
  CANCELLATION_MARKER_FILE,
  cancellationMarkerPath,
  cancellationPayload,
  clearCancellationMarker,
  readCancellationMarker,
  writeCancellationMarker,
} from "../internal/execution/cancellation/cancellation.js";
export {
  isExplicitlyRetryable,
  isRetryableStepFailure,
  shouldRetryStepFailure,
  TRANSIENT_FAILURE_CODES,
} from "../internal/execution/failures/failures.js";
export { readInteractiveSessionProtocol } from "../internal/execution/interactive-session/interactive-session.js";
export type {
  ExecutionPolicyConfigSource,
  ResolveExecutionPolicyOptions,
} from "../internal/execution/policy/policy.js";
export {
  DEFAULT_AGENT_EXECUTION,
  resolveAgentExecutionConfig,
  resolveExecutionPolicy,
} from "../internal/execution/policy/policy.js";
export type { LatestUnresolvedFailure } from "../internal/execution/retry/retry.js";
export { selectLatestUnresolvedFailure } from "../internal/execution/retry/retry.js";
export type {
  RequestCancellationOutcome,
  Result,
  RunWorkflowOptions,
  RunWorkflowRetryOptions,
  RunWorkflowTrackRetryOptions,
  WaitResultDetails,
} from "../internal/execution/run-workflow/run-workflow.js";
export {
  findAnsweredParallelBranches,
  requestCancellation,
  runWorkflow,
} from "../internal/execution/run-workflow/run-workflow.js";
export { subPrompt } from "../internal/execution/sub-prompts/sub-prompts.js";
