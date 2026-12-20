import type { PlainObject } from "../../json/json.js";
import type { Failure } from "../failures/failures.js";

/**
 * The folded run-state contract family: the one declaration of the in-memory
 * event-fold shapes, branch-identity statuses, and the run-state schema
 * version. The fold is derived from the event trail and is never persisted as
 * a snapshot; the writer, reducer and summary projections import these shapes
 * rather than restating them.
 */

/** Bumped when a folded run-state shape changes incompatibly. */
export const RUN_STATE_SCHEMA_VERSION = 1;

/** Run-level execution status derived from the trail. */
export type RunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";

/** Per-branch lifecycle status. */
export type BranchStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "waiting"
  | "cancelled"
  | "split";

/** Terminal kind recorded on a run or branch when it reaches a terminal state. */
export type TrackTerminalKind =
  | "absoluteDone"
  | "absoluteFail"
  | "failure"
  | "waiting"
  | "cancelled";

/** Failure policy in force; `mixed` is derived when branches disagree. */
export type RunFailurePolicy = "fail-fast" | "all-settled" | "mixed";

/** The wait record a branch carries while parked on a durable wait. */
interface RunStateWait {
  readonly stepId: string;
  readonly waitId: string;
  readonly kind?: "input" | "check";
  readonly message: string;
  readonly retryAfterSeconds?: number;
  readonly artifactPaths: {
    readonly requestFile: string;
    readonly answerFile: string;
  };
}

/** A pending durable wait in the current lifecycle cycle, folded from the trail. */
interface RunStatePendingWait {
  readonly stepId?: string;
  readonly waitId?: string;
  readonly branchId: string;
  readonly waitKey?: string;
  readonly message?: string;
  readonly answerFile?: string;
}

/**
 * One branch in the folded run state. Every field is derived from the trail's
 * `branch.created` / `branch.statusChanged` events and branch-attributed step
 * events; there is no durable branch snapshot file.
 */
export interface RunStateBranch {
  readonly branchId: string;
  readonly parentBranchId?: string;
  readonly requestedBranchId?: string;
  readonly joinContinuation?: boolean;
  readonly pendingPostJoin?: boolean;
  readonly status: BranchStatus;
  readonly workflowId: string;
  readonly source: string;
  readonly splitSource?: string;
  readonly output: PlainObject;
  readonly failure?: Failure;
  readonly wait?: RunStateWait;
  readonly terminalKind?: "absoluteDone" | "absoluteFail";
  readonly message?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly latestStepIndex: number;
  readonly latestStepId?: string;
}

/** Attempt accounting for one (branch, step) in the current lifecycle cycle. */
export interface RunStateAttempt {
  readonly branchId: string;
  readonly stepId: string;
  /** 1-based ordinal of the current `step.started` for this branch+step pair. */
  readonly occurrence: number;
  /** `step.attemptFailed` events recorded for this occurrence. */
  readonly failures: number;
  readonly lastFailure?: Failure;
  /** True once a step.completed/failed/cancelled closes this occurrence. */
  readonly closed?: boolean;
}

/**
 * The folded run state: a pure function of the event trail. `status` is never
 * independently assigned; it is derived from the terminal event of the current
 * lifecycle cycle, pending waits, and branch settlement.
 */
export interface RunState {
  readonly schemaVersion: typeof RUN_STATE_SCHEMA_VERSION;
  readonly runId: string;
  readonly workflowId?: string;
  readonly status: RunStatus;
  readonly failurePolicy: RunFailurePolicy;
  readonly rootBranchId: string;
  readonly splitOccurred: boolean;
  readonly branches: readonly RunStateBranch[];
  readonly pendingWaits: readonly RunStatePendingWait[];
  readonly attempts: readonly RunStateAttempt[];
  readonly ownerPid?: number;
  readonly lockNonce?: string;
  readonly terminalBranchId?: string;
  readonly terminalKind?: TrackTerminalKind;
  readonly terminalOutput?: PlainObject;
  readonly failure?: Failure;
  readonly lastEventId?: string;
  readonly lastEventTimestamp?: string;
  readonly updatedAt: string;
  /** True after a reopen until the new cycle records its first branch/step activity. */
  readonly awaitBranchActivity?: boolean;
}
