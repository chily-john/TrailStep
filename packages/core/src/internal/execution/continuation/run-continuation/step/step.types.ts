import type {
  RetryPolicyInput,
  TimeoutPolicyInput,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../../contracts/agents/agents.types.js";
import type { Event } from "../../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../../contracts/failures/failures.js";
import type { RunState } from "../../../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import type { ContinuationResult, ParallelOptions } from "../../../../authoring/step/step.js";
import type { CancellationMarker } from "../../../cancellation/cancellation.js";
import type { ResumedWaitDetails, WaitingWait } from "../wait/wait.js";

export interface RunContinuationOptions {
  readonly node: ContinuationResult;
  readonly runId: string;
  readonly workflowId: string;
  readonly emit: (event: Event) => Promise<void>;
  readonly getRunState?: () => RunState;
  readonly maxSteps: number;
  readonly initialSource: string;
  readonly initialExecutedSteps?: number;
  readonly allocateStepIndex?: () => number;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowTimeout?: TimeoutPolicyInput;
  /**
   * Workflow-level retry tier (from `Workflow.retry`) applied when a step does
   * not configure its own `retry`. Follows the same resolution order as
   * timeouts: step > workflow > global (`settings.retry`).
   */
  readonly workflowRetry?: RetryPolicyInput;
  readonly runDir: string;
  readonly projectCwd?: string;
  readonly cwd: string;
  readonly trailstepConfig?: TrailStepConfig;
  /** Environment used for agent spawn resolution and interactive spawn inheritance. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Working-agent process runner typed through the run-context contract seam:
   * the continuation passes it down to dispatch, never calls it itself.
   */
  readonly workingAgentProcessRunner?: import("../../../../../contracts/run-context/run-context.types.js").RunContextWorkingAgentProcessRunner;
  readonly providerWorkingRunner?: import("../../../../../contracts/process/process.types.js").ProviderWorkingRunner;
  readonly processRunner?: import("../../../../../contracts/process/process.types.js").InteractiveProcessRunner;
  /** Explicit/test seam for whether interactive steps have an attached TTY. */
  readonly interactiveAttached?: boolean;
  readonly resumeWait?: ResumeWaitOptions;
  readonly returnContinuationArrays?: boolean;
  /**
   * Durable scheduler branch executing this continuation (A2b). Authoritative
   * and explicit: set by the branch runner so agent dispatches can record
   * provenance without inferring branches from event proximity. Absent when a
   * continuation runs without a scheduler (standalone entry points, tests).
   */
  readonly branchId?: string;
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
    };
