import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { RunRuntimeOptions } from "../../../../contracts/run-context/run-context.types.js";
import type {
  BranchStatus,
  TrackTerminalKind,
} from "../../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelFailurePolicy } from "../../../authoring/step/step.js";
import type { CancellationMarker } from "../../cancellation/cancellation.js";
import type {
  ResumeWaitOptions,
  RunContinuationResult,
  WaitingWait,
  WorkflowInvocationContext,
  WorkflowInvocationFrame,
} from "../../continuation/continuation.js";

export type RunWorkflowTrackRetryOptions =
  | { readonly mode: "failed-only" }
  | { readonly mode: "branch"; readonly branchId: string }
  | { readonly mode: "wait-answered" };

export interface RunRootContinuationArraySchedulerOptions extends RunRuntimeOptions {
  readonly nodes: readonly ContinuationResult[];
  readonly rootIsArray?: boolean;
  readonly workflowId: string;
  readonly emitBranchEvent?: (event: Event) => Promise<void>;
  readonly previousEvents?: readonly Event[];
  readonly initialSource: string;
  readonly workers?: number;
  /** Saved-retry/wait-answered branch resume map; scheduler-specific. */
  readonly retry?: {
    readonly initialExecutedSteps: number;
    readonly track?: RunWorkflowTrackRetryOptions;
  };
  readonly waitResumeBranches?: Readonly<Record<string, ResumeWaitOptions>>;
  readonly resumeWaitBranchOutput?: boolean;
  /** Optional root-continuation invocation frames supplied by a resume path. */
  readonly initialInvocationFrames?: readonly WorkflowInvocationFrame[];
  /** Optional root-continuation workflow context supplied by a resume path. */
  readonly initialWorkflowContext?: WorkflowInvocationContext;
  // Restated as direct members (with carrier-indexed types) beside the shared
  // `RunRuntimeOptions` inheritance; they are this bag's own shape and keep
  // every runtime option required so a construction site cannot silently drop one.
  readonly runId: RunRuntimeOptions["runId"];
  readonly emit: RunRuntimeOptions["emit"];
  readonly getRunState: RunRuntimeOptions["getRunState"];
  readonly maxSteps: RunRuntimeOptions["maxSteps"];
  readonly workflowAgents: RunRuntimeOptions["workflowAgents"];
  readonly workflowTimeout: RunRuntimeOptions["workflowTimeout"];
  readonly workflowRetry: RunRuntimeOptions["workflowRetry"];
  readonly runDir: RunRuntimeOptions["runDir"];
  readonly tmpDir: RunRuntimeOptions["tmpDir"];
  readonly projectCwd: RunRuntimeOptions["projectCwd"];
  readonly cwd: RunRuntimeOptions["cwd"];
  readonly trailstepConfig: RunRuntimeOptions["trailstepConfig"];
  /** Environment used for agent spawn resolution and interactive spawn inheritance. */
  readonly env: RunRuntimeOptions["env"];
  readonly workingAgentProcessRunner: RunRuntimeOptions["workingAgentProcessRunner"];
  readonly providerWorkingRunner: RunRuntimeOptions["providerWorkingRunner"];
  readonly providerStderrMode: RunRuntimeOptions["providerStderrMode"];
  readonly processRunner: RunRuntimeOptions["processRunner"];
  /** Explicit/test seam for whether interactive steps have an attached TTY. */
  readonly interactiveAttached: RunRuntimeOptions["interactiveAttached"];
}

export type { BranchStatus, TrackTerminalKind };

type AbsoluteTerminalKind = "absoluteDone" | "absoluteFail";

export interface BranchState {
  readonly branchId: string;
  readonly parentBranchId?: string;
  readonly requestedBranchId?: string;
  readonly joinContinuation?: boolean;
  pendingPostJoin?: boolean;
  readonly workflowId: string;
  createdAt: string;
  status: BranchStatus;
  output?: PlainObject;
  failure?: Failure;
  wait?: WaitingWait;
  terminalKind?: AbsoluteTerminalKind;
  message?: string;
  source: string;
  splitSource?: string;
  updatedAt: string;
  latestStepIndex: number;
  latestStepId?: string;
  /** In-memory current workflow context for the branch; not persisted. */
  workflowContext?: WorkflowInvocationContext;
  /** In-memory plan path used to derive branchKey at creation; not persisted. */
  planPath?: readonly number[];
  /** In-memory branch identity key recorded on branch.created; not persisted. */
  branchKey?: string;
  /** In-memory scheduling metadata captured into branch.created. */
  failurePolicy?: ParallelFailurePolicy;
  parallelGroupId?: string;
  parallelConcurrency?: number;
  lastEmittedSnapshot?: string;
}

export interface PendingJoin {
  readonly parentBranchId: string;
  readonly childBranchIds: readonly string[];
  readonly source: string;
  readonly failurePolicy: ParallelFailurePolicy;
  readonly postContinuation: (
    output: PlainObject,
  ) => ContinuationResult | Promise<ContinuationResult>;
  readonly afterPostContinuation?: (
    output: PlainObject,
  ) => ContinuationResult | Promise<ContinuationResult>;
  readonly afterPostContinuations?: readonly ((
    output: PlainObject,
  ) => ContinuationResult | Promise<ContinuationResult>)[];
  completed: Readonly<Record<string, PlainObject>>;
  /** Per-post-stage workflow context, aligned with the post fields. */
  readonly postStageContexts?: readonly (WorkflowInvocationContext | undefined)[];
}

export interface QueuedBranch {
  readonly node: ContinuationResult;
  readonly branch: BranchState;
  readonly source: string;
  readonly requireRunnableBranchCandidate: boolean;
  readonly parallelGroupId?: string;
  readonly parallelConcurrency?: number;
  readonly failurePolicy: ParallelFailurePolicy;
}

/**
 * Mutable state shared by the scheduler entry point and its focused helpers.
 */
export interface TrackTerminalization {
  readonly promise: Promise<void>;
  phase: "barrier" | "closed";
}

export interface SchedulerRuntime {
  readonly options: RunRootContinuationArraySchedulerOptions;
  readonly branches: BranchState[];
  readonly queue: QueuedBranch[];
  readonly pendingJoins: PendingJoin[];
  readonly activeByParallelGroup: Map<string, number>;
  /** Aborted once when the track terminalizes; the in-flight execution signal. */
  readonly trackAbort: AbortController;
  workers: number;
  rootBranchId: string;
  splitOccurred: boolean;
  nextStepIndex: number;
  terminalResult: RunContinuationResult | undefined;
  terminalBranchId: string | undefined;
  terminalKind: TrackTerminalKind | undefined;
  terminalization: TrackTerminalization | undefined;
  terminalCancellation: CancellationMarker | undefined;
  /** Current step accepted as started per branch (for cancelled-step pairing). */
  readonly acceptedStartedStepIdByBranch: Map<string, string>;
  /** In-flight worker settlements keyed by the branch that owns the worker. */
  readonly trackedWorkers: Map<string, Promise<void>>;
}

export type SchedulerBranchScheduling = {
  readonly parallelGroupId?: string;
  readonly parallelConcurrency?: number;
  readonly failurePolicy?: ParallelFailurePolicy;
};

export type NormalizedParallelOptions = {
  readonly concurrency?: number;
  readonly failurePolicy: ParallelFailurePolicy;
};
