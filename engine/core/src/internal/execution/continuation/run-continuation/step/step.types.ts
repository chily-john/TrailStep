import type {
  RetryPolicyInput,
  TimeoutPolicyInput,
  WorkflowAgentRole,
} from "../../../../../contracts/agents/agents.types.js";
import type { Failure } from "../../../../../contracts/failures/failures.js";
import type { RunRuntimeOptions } from "../../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import type { normalizeShape } from "../../../../authoring/shape/shape.js";
import type { ContinuationResult, ParallelOptions } from "../../../../authoring/step/step.js";
import type { CancellationMarker } from "../../../cancellation/cancellation.js";
import type { ResumedWaitDetails, WaitingWait } from "../wait/wait.js";

export interface WorkflowInvocationContext {
  readonly workflowId: string;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowTimeout?: TimeoutPolicyInput;
  readonly workflowRetry?: RetryPolicyInput;
  readonly workflowOutputSchema?: ReturnType<typeof normalizeShape>;
}

export interface WorkflowInvocationFrame extends WorkflowInvocationContext {
  readonly invocationWorkflowId: string;
  readonly postContinuation?: ContinuationPostHandler;
}

export interface RunContinuationOptions extends RunRuntimeOptions {
  readonly node: ContinuationResult;
  readonly workflowId: string;
  // Restated as direct members (with carrier-indexed types) beside the shared
  // `RunRuntimeOptions` inheritance; they are this bag's own shape and keep
  // every runtime option required so a construction site cannot silently drop one.
  readonly runId: RunRuntimeOptions["runId"];
  readonly emit: RunRuntimeOptions["emit"];
  readonly getRunState: RunRuntimeOptions["getRunState"];
  readonly maxSteps: RunRuntimeOptions["maxSteps"];
  readonly initialSource: string;
  readonly initialExecutedSteps?: number;
  readonly allocateStepIndex?: () => number;
  readonly workflowAgents: RunRuntimeOptions["workflowAgents"];
  readonly workflowTimeout: RunRuntimeOptions["workflowTimeout"];
  /**
   * Workflow-level retry tier (from `Workflow.retry`) applied when a step does
   * not configure its own `retry`. Follows the same resolution order as
   * timeouts: step > workflow > global (`settings.retry`).
   */
  readonly workflowRetry: RunRuntimeOptions["workflowRetry"];
  readonly runDir: RunRuntimeOptions["runDir"];
  readonly tmpDir: RunRuntimeOptions["tmpDir"];
  readonly projectCwd: RunRuntimeOptions["projectCwd"];
  readonly cwd: RunRuntimeOptions["cwd"];
  readonly trailstepConfig: RunRuntimeOptions["trailstepConfig"];
  /** Environment used for agent spawn resolution and interactive spawn inheritance. */
  readonly env: RunRuntimeOptions["env"];
  /**
   * Working-agent process runner typed through the run-context contract seam:
   * the continuation passes it down to dispatch, never calls it itself.
   */
  readonly workingAgentProcessRunner: RunRuntimeOptions["workingAgentProcessRunner"];
  readonly providerWorkingRunner: RunRuntimeOptions["providerWorkingRunner"];
  readonly providerStderrMode: RunRuntimeOptions["providerStderrMode"];
  readonly processRunner: RunRuntimeOptions["processRunner"];
  /** Explicit/test seam for whether interactive steps have an attached TTY. */
  readonly interactiveAttached: RunRuntimeOptions["interactiveAttached"];
  readonly resumeWait?: ResumeWaitOptions;
  /**
   * Reconstructed invocation frame stack for a resumed continuation. Frames
   * pop on `done` (validating each invoked output and running its post), so a
   * live branch child starts with an empty stack plus `initialWorkflowContext`.
   */
  readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
  /**
   * Reconstructed current workflow context (id/agents/timeout/retry/output
   * schema) for a resumed continuation or a live branch child.
   */
  readonly initialWorkflowContext?: WorkflowInvocationContext;
  readonly returnContinuationArrays?: boolean;
  /**
   * Durable scheduler branch executing this continuation (A2b). Authoritative
   * and explicit: set by the branch runner so agent dispatches can record
   * provenance without inferring branches from event proximity. Absent when a
   * continuation runs without a scheduler (standalone entry points, tests).
   */
  readonly branchId?: string;
  /**
   * Internal scheduler execution signal. Aborted with a derived
   * WorkflowCancellationError marker when the track terminalizes; between-step
   * checks return a cancelled result instead of starting new work.
   */
  readonly executionSignal?: AbortSignal;
}

export interface ResumeWaitOptions {
  readonly stepId: string;
  readonly stepIndex: number;
  readonly phaseIndex: number;
  readonly phaseValue: PlainObject;
  readonly waitOutputs: Readonly<Record<string, PlainObject>>;
  readonly seenWaitIds: readonly string[];
  readonly wait: ResumedWaitDetails;
  /**
   * Durable scheduler branch owning the resumed wait, when the wait belongs
   * to a branch rather than the implicit root continuation.
   */
  readonly branchId?: string;
  /**
   * Resolved continuation node to resume from (for branch-scoped waits this is
   * the waiting step node resolved out of the parallel start tree). When absent,
   * the caller resumes from the node it would otherwise run from.
   */
  readonly startNode?: ContinuationResult;
  /**
   * Branch container workflow context reconstructed from replay, used when a
   * live branch child resumes inside an invocation frame chain.
   */
  readonly workflowContext?: WorkflowInvocationContext;
  /**
   * Reconstructed invocation frames for an unsplit root wait resume (the
   * main continuation), omitted for branch children whose done must not pop
   * enclosing stage frames.
   */
  readonly invocationFrames?: readonly WorkflowInvocationFrame[];
}

export type ContinuationPostHandler = (
  output: PlainObject,
) => ContinuationResult | Promise<ContinuationResult>;

export type StepPostContinuations = {
  readonly postContinuation?: ContinuationPostHandler;
  readonly afterPostContinuation?: ContinuationPostHandler;
  /**
   * Additional post stages after `afterPostContinuation`, in execution order.
   * Used when more than two continuation posts (parallel node post plus
   * enclosing workflow invocation posts) must compose after a split join.
   */
  readonly afterPostContinuations?: readonly ContinuationPostHandler[];
  /**
   * Workflow context each post stage's returned continuation runs under,
   * aligned with `[postContinuation, afterPostContinuation, ...afterPostContinuations]`.
   */
  readonly postStageContexts?: readonly (WorkflowInvocationContext | undefined)[];
};

export type RunContinuationResult =
  | { readonly status: "success"; readonly output: PlainObject; readonly message?: string }
  | { readonly status: "failure"; readonly failure: Failure; readonly message?: string }
  | { readonly status: "absoluteSuccess"; readonly output: PlainObject; readonly message?: string }
  | { readonly status: "absoluteFailure"; readonly failure: Failure; readonly message?: string }
  | { readonly status: "waiting"; readonly wait: WaitingWait }
  | { readonly status: "cancelled"; readonly cancellation: CancellationMarker }
  | {
      readonly status: "split";
      readonly nodes: readonly ContinuationResult[];
      readonly source: string;
      readonly parallelOptions?: ParallelOptions;
      readonly postContinuation?: ContinuationPostHandler;
      readonly afterPostContinuation?: ContinuationPostHandler;
      readonly afterPostContinuations?: readonly ContinuationPostHandler[];
      readonly postStageContexts?: readonly (WorkflowInvocationContext | undefined)[];
      readonly workflowContext?: WorkflowInvocationContext;
    };
