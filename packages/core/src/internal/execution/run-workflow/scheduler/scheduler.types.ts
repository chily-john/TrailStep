import type {
  RetryPolicyInput,
  TimeoutPolicyInput,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../contracts/agents/agents.types.js";
import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type {
  InteractiveProcessRunner,
  ProviderWorkingRunner,
} from "../../../../contracts/process/process.types.js";
import type { RunContextWorkingAgentProcessRunner } from "../../../../contracts/run-context/run-context.types.js";
import type {
  BranchStatus,
  RunState,
  TrackTerminalKind,
} from "../../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelFailurePolicy } from "../../../authoring/step/step.js";
import type {
  ResumeWaitOptions,
  RunContinuationResult,
  WaitingWait,
} from "../../continuation/continuation.js";

export type RunWorkflowTrackRetryOptions =
  | { readonly mode: "failed-only" }
  | { readonly mode: "branch"; readonly branchId: string }
  | { readonly mode: "wait-answered" };

export interface RunRootContinuationArraySchedulerOptions {
  readonly nodes: readonly ContinuationResult[];
  readonly rootIsArray?: boolean;
  readonly runId: string;
  readonly workflowId: string;
  readonly emit: (event: Event) => Promise<void>;
  readonly emitBranchEvent?: (event: Event) => Promise<void>;
  readonly getRunState?: () => RunState;
  readonly previousEvents?: readonly Event[];
  readonly maxSteps: number;
  readonly initialSource: string;
  readonly workers?: number;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowTimeout?: TimeoutPolicyInput;
  /** Workflow-level retry tier forwarded to each branch's continuation. */
  readonly workflowRetry?: RetryPolicyInput;
  readonly runDir: string;
  readonly projectCwd?: string;
  readonly cwd: string;
  readonly trailstepConfig?: TrailStepConfig;
  /** Environment used for agent spawn resolution and interactive spawn inheritance. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly workingAgentProcessRunner?: RunContextWorkingAgentProcessRunner;
  readonly providerWorkingRunner?: ProviderWorkingRunner;
  readonly processRunner?: InteractiveProcessRunner;
  /** Explicit/test seam for whether interactive steps have an attached TTY. */
  readonly interactiveAttached?: boolean;
  readonly retry?: {
    readonly initialExecutedSteps: number;
    readonly track?: RunWorkflowTrackRetryOptions;
  };
  readonly waitResumeBranches?: Readonly<Record<string, ResumeWaitOptions>>;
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

interface PendingJoin {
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
export interface SchedulerRuntime {
  readonly options: RunRootContinuationArraySchedulerOptions;
  readonly branches: BranchState[];
  readonly queue: QueuedBranch[];
  readonly pendingJoins: PendingJoin[];
  readonly activeByParallelGroup: Map<string, number>;
  workers: number;
  rootBranchId: string;
  splitOccurred: boolean;
  nextStepIndex: number;
  terminalResult: RunContinuationResult | undefined;
  terminalBranchId: string | undefined;
  terminalKind: TrackTerminalKind | undefined;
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
