import type { Event } from "../../../contracts/events/events.types.js";
import {
  type BranchStatus,
  RUN_STATE_SCHEMA_VERSION,
  type RunFailurePolicy,
  type RunState,
  type RunStateAttempt,
  type RunStateBranch,
} from "../../../contracts/run-state/run-state.types.js";
import { isPlainObject } from "../../../json/json.js";
import {
  branchFailurePolicyFold,
  branchWaitFromPayload,
  clearResolvedBranchWait,
  closeAttempt,
  createImplicitBranch,
  finalizedCancelledBranches,
  isFailure,
  parseBranchStatus,
  parseFailurePolicy,
  parseTerminalKind,
  payloadNumber,
  payloadString,
  replaceBranch,
  waitingBranchIdsOf,
} from "./branch-state.js";
import {
  clearBranchWaitRecords,
  currentWaitRecords,
  type FoldWaitRecord,
  foldWaitRecords,
  pendingWaitEventsFromRecords,
  toPublicPendingWaits,
  type WaitCancellationAmbiguity,
  waitAmbiguitiesFromRecords,
  waitEventBranchId,
  waitEventKey,
  waitEventsFromRecords,
} from "./wait-state.js";

interface EmptyRunStateOptions {
  readonly runId?: string;
  readonly workflowId?: string;
  readonly ownerPid?: number;
  readonly lockNonce?: string;
}

/** The starting fold before any event: one implicit root branch and no terminal. */
export function emptyRunState(options: EmptyRunStateOptions = {}): RunState {
  return {
    schemaVersion: RUN_STATE_SCHEMA_VERSION,
    runId: options.runId ?? "",
    ...(options.workflowId === undefined ? {} : { workflowId: options.workflowId }),
    status: "running",
    failurePolicy: "fail-fast",
    rootBranchId: "root",
    splitOccurred: false,
    branches: [],
    pendingWaits: [],
    attempts: [],
    ...(options.ownerPid === undefined ? {} : { ownerPid: options.ownerPid }),
    ...(options.lockNonce === undefined ? {} : { lockNonce: options.lockNonce }),
    updatedAt: "",
  };
}

/** Internal fold state carried across single-event reductions. */
export interface RunStateFoldState {
  readonly run: RunState;
  readonly waitRecords: readonly FoldWaitRecord[];
  readonly eventCount: number;
  readonly cycleStartIndex: number;
}

/** The fold plus the derived wait views every query consumes. */
export interface RunStateFold {
  readonly state: RunState;
  readonly pendingWaitEvents: readonly Event[];
  readonly currentPendingWaitEvents: readonly Event[];
  readonly ambiguities: readonly WaitCancellationAmbiguity[];
  readonly waitingBranchIds: ReadonlySet<string>;
}

const TERMINAL_BRANCH_STATUSES: ReadonlySet<BranchStatus> = new Set([
  "done",
  "failed",
  "cancelled",
]);

function isTerminalBranchStatus(status: BranchStatus): boolean {
  return TERMINAL_BRANCH_STATUSES.has(status);
}

/**
 * `RunState.status` is a function of the fold, never an independently assigned
 * value: the current cycle's terminal event wins, then pending waits, then a
 * reopen that has not yet recorded branch activity, then branch settlement.
 */
function deriveStatus(state: RunState): RunState["status"] {
  if (state.terminalKind === "absoluteDone") return "completed";
  if (state.terminalKind === "absoluteFail" || state.terminalKind === "failure") return "failed";
  if (state.terminalKind === "cancelled") return "cancelled";
  if (state.terminalKind === "waiting") return "waiting";
  if (
    state.pendingWaits.length > 0 ||
    state.branches.some((branch) => branch.status === "waiting")
  ) {
    return "waiting";
  }
  if (state.awaitBranchActivity === true) return "running";
  if (
    state.branches.length > 0 &&
    state.branches.every((branch) => isTerminalBranchStatus(branch.status))
  ) {
    return "completed";
  }
  return "running";
}

function withDerivedStatus(state: RunState): RunState {
  return { ...state, status: deriveStatus(state) };
}

/**
 * Project the internal fold to the public `RunState`. A terminal cancellation
 * finalizes branches and withholds every pending-wait view, while the
 * unprojected fold (underlying branches and wait records) stays intact so a
 * later reopen restores the waiting branch and wait.
 */
export function projectRunState(fold: RunStateFoldState): RunState {
  const cancelled = fold.run.terminalKind === "cancelled";
  const waitingBranchIds = cancelled ? new Set<string>() : waitingBranchIdsOf(fold.run.branches);
  const current = cancelled
    ? []
    : currentWaitRecords(fold.waitRecords, fold.cycleStartIndex, waitingBranchIds);
  const branches = cancelled ? finalizedCancelledBranches(fold.run.branches) : fold.run.branches;
  return withDerivedStatus({
    ...fold.run,
    branches,
    pendingWaits: toPublicPendingWaits(current),
  });
}

function seedWaitRecordsFromState(state: RunState): readonly FoldWaitRecord[] {
  return state.pendingWaits.map((wait, index) => ({
    eventIndex: index,
    branchId: wait.branchId,
    ...(wait.waitKey === undefined ? {} : { waitKey: wait.waitKey }),
    ...(wait.stepId === undefined ? {} : { stepId: wait.stepId }),
    ...(wait.waitId === undefined ? {} : { waitId: wait.waitId }),
    ...(wait.message === undefined ? {} : { message: wait.message }),
    ...(wait.answerFile === undefined ? {} : { answerFile: wait.answerFile }),
  }));
}

/** Open the internal fold from an initial public state (writer/recovery). */
export function openRunStateFold(initialState: RunState = emptyRunState()): RunStateFoldState {
  return {
    run: { ...initialState, pendingWaits: [] },
    waitRecords: seedWaitRecordsFromState(initialState),
    eventCount: 0,
    cycleStartIndex: 0,
  };
}

/** Fold one event into the internal fold state. Pure: returns a new state object. */
function foldRunStateEvent(fold: RunStateFoldState, event: Event): RunStateFoldState {
  const eventIndex = fold.eventCount;
  const payload = event.payload;
  const base: RunState = {
    ...fold.run,
    lastEventId: event.id,
    lastEventTimestamp: event.timestamp,
    updatedAt: event.timestamp,
  };
  let waitRecords = fold.waitRecords;
  let cycleStartIndex = fold.cycleStartIndex;
  let run: RunState;

  switch (event.type) {
    case "workflow.started": {
      waitRecords = foldWaitRecords(waitRecords, event, eventIndex);
      run = {
        ...base,
        runId: event.runId,
        workflowId: event.workflowId,
        terminalKind: undefined,
        terminalBranchId: undefined,
        terminalOutput: undefined,
        failure: undefined,
        attempts: [],
        awaitBranchActivity: false,
        status: "running",
      };
      break;
    }
    case "workflow.resumed":
    case "workflow.retryStarted": {
      cycleStartIndex = eventIndex + 1;
      run = {
        ...base,
        status: "running",
        terminalKind: undefined,
        terminalBranchId: undefined,
        terminalOutput: undefined,
        failure: undefined,
        awaitBranchActivity: true,
      };
      break;
    }
    case "workflow.completed": {
      const output = isPlainObject(payload.output) ? payload.output : undefined;
      const terminalBranch = fold.run.branches.find(
        (branch) => branch.terminalKind === "absoluteDone",
      );
      run = {
        ...base,
        terminalKind: "absoluteDone",
        ...(terminalBranch === undefined ? {} : { terminalBranchId: terminalBranch.branchId }),
        terminalOutput: output,
        failure: undefined,
        awaitBranchActivity: false,
      };
      break;
    }
    case "workflow.failed": {
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const absoluteFailureBranch = fold.run.branches.find(
        (branch) => branch.terminalKind === "absoluteFail",
      );
      const failedBranch =
        absoluteFailureBranch ??
        [...fold.run.branches]
          .reverse()
          .find(
            (branch) =>
              branch.status === "failed" &&
              branch.failure !== undefined &&
              failure !== undefined &&
              branch.failure.code === failure.code &&
              branch.failure.message === failure.message,
          );
      run = {
        ...base,
        terminalKind: absoluteFailureBranch === undefined ? "failure" : "absoluteFail",
        ...(failedBranch === undefined ? {} : { terminalBranchId: failedBranch.branchId }),
        failure,
        terminalOutput: undefined,
        awaitBranchActivity: false,
      };
      break;
    }
    case "workflow.cancelled": {
      run = {
        ...base,
        terminalKind: "cancelled",
        awaitBranchActivity: false,
      };
      break;
    }
    case "branch.created": {
      const branchId = payloadString(payload, "branchId");
      if (branchId === undefined) {
        run = base;
        break;
      }
      const policy = parseFailurePolicy(payload.failurePolicy) ?? "fail-fast";
      const policyMap = new Map<string, RunFailurePolicy>(
        fold.run.branches.map((branch) => [branch.branchId, fold.run.failurePolicy]),
      );
      policyMap.set(branchId, policy);
      const created: RunStateBranch = {
        branchId,
        status: "queued",
        workflowId: payloadString(payload, "workflowId") ?? event.workflowId,
        source: payloadString(payload, "source") ?? "",
        output: {},
        createdAt: event.timestamp,
        updatedAt: event.timestamp,
        latestStepIndex: 0,
        ...(payloadString(payload, "parentBranchId") === undefined
          ? {}
          : { parentBranchId: payloadString(payload, "parentBranchId") }),
        ...(payloadString(payload, "requestedBranchId") === undefined
          ? {}
          : { requestedBranchId: payloadString(payload, "requestedBranchId") }),
        ...(payload.joinContinuation === true ? { joinContinuation: true } : {}),
        ...(payload.pendingPostJoin === true ? { pendingPostJoin: true } : {}),
        ...(payloadString(payload, "splitSource") === undefined
          ? {}
          : { splitSource: payloadString(payload, "splitSource") }),
      };
      const parentBranchId = payloadString(payload, "parentBranchId");
      run = {
        ...base,
        branches: replaceBranch(fold.run.branches, created),
        splitOccurred: fold.run.splitOccurred || parentBranchId !== undefined,
        failurePolicy: branchFailurePolicyFold(fold.run.failurePolicy, policyMap),
        awaitBranchActivity: false,
      };
      break;
    }
    case "branch.statusChanged": {
      const branchId = payloadString(payload, "branchId");
      if (branchId === undefined) {
        run = base;
        break;
      }
      const existing =
        fold.run.branches.find((branch) => branch.branchId === branchId) ??
        createImplicitBranch(event, branchId, "queued");
      const status = parseBranchStatus(payload.status) ?? existing.status;
      if (status !== "waiting") {
        waitRecords = clearBranchWaitRecords(waitRecords, branchId);
      }
      const terminalKind = parseTerminalKind(payload.terminalKind);
      const output = isPlainObject(payload.output) ? payload.output : undefined;
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const message = payloadString(payload, "message");
      const splitSource = payloadString(payload, "splitSource");
      const latestStepIndex = payloadNumber(payload, "latestStepIndex");
      const latestStepId = payloadString(payload, "latestStepId");
      const wait = branchWaitFromPayload(payload, event);
      const pendingPostJoin =
        payload.pendingPostJoin === true
          ? true
          : payload.pendingPostJoin === false
            ? undefined
            : existing.pendingPostJoin;
      const { wait: _wait, pendingPostJoin: _pendingPostJoin, ...existingRest } = existing;
      // Only a waiting transition owns wait metadata: a later running/done/
      // failed/cancelled status clears the branch wait instead of letting a
      // stale snapshot resurrect it.
      const baseBranch: RunStateBranch = {
        ...existingRest,
        status,
        output: output ?? existing.output,
        updatedAt: event.timestamp,
        ...(status === "waiting" && existing.wait !== undefined ? { wait: existing.wait } : {}),
      };
      const next: RunStateBranch = {
        ...baseBranch,
        ...(failure === undefined ? {} : { failure }),
        ...(message === undefined ? {} : { message }),
        ...(splitSource === undefined ? {} : { splitSource }),
        ...(pendingPostJoin === true ? { pendingPostJoin: true } : {}),
        ...(latestStepIndex === undefined ? {} : { latestStepIndex }),
        ...(latestStepId === undefined ? {} : { latestStepId }),
        ...(terminalKind === undefined ||
        (terminalKind !== "absoluteDone" && terminalKind !== "absoluteFail")
          ? {}
          : { terminalKind }),
        ...(status !== "waiting" || wait === undefined ? {} : { wait }),
      };
      run = {
        ...base,
        branches: replaceBranch(fold.run.branches, next),
        awaitBranchActivity: false,
      };
      break;
    }
    case "step.started": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      const existing =
        fold.run.branches.find((branch) => branch.branchId === branchId) ??
        createImplicitBranch(event, branchId, "running");
      const latestStepIndex = payloadNumber(payload, "stepIndex");
      const next: RunStateBranch = {
        ...existing,
        status: existing.status === "queued" ? "running" : existing.status,
        updatedAt: event.timestamp,
        ...(event.stepId === undefined ? {} : { latestStepId: event.stepId }),
        ...(latestStepIndex === undefined ? {} : { latestStepIndex }),
      };
      const keyBranchId = payloadString(payload, "branchId") ?? "root";
      const previousAttempt =
        event.stepId === undefined
          ? undefined
          : fold.run.attempts.find(
              (attempt) => attempt.branchId === keyBranchId && attempt.stepId === event.stepId,
            );
      const attempt: RunStateAttempt | undefined =
        event.stepId === undefined || keyBranchId === undefined
          ? undefined
          : previousAttempt !== undefined && previousAttempt.closed !== true
            ? previousAttempt
            : {
                branchId: keyBranchId,
                stepId: event.stepId,
                occurrence: (previousAttempt?.occurrence ?? 0) + 1,
                failures: 0,
              };
      const attempts =
        attempt === undefined
          ? fold.run.attempts
          : [
              ...fold.run.attempts.filter(
                (entry) =>
                  !(entry.branchId === attempt.branchId && entry.stepId === attempt.stepId),
              ),
              attempt,
            ];
      run = {
        ...base,
        branches: replaceBranch(fold.run.branches, next),
        attempts,
        awaitBranchActivity: false,
      };
      break;
    }
    case "step.attemptFailed": {
      if (event.stepId === undefined) {
        run = base;
        break;
      }
      const branchId = payloadString(payload, "branchId") ?? "root";
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const existing = fold.run.attempts.find(
        (attempt) => attempt.branchId === branchId && attempt.stepId === event.stepId,
      );
      const nextAttempt: RunStateAttempt = {
        branchId,
        stepId: event.stepId,
        occurrence: existing?.occurrence ?? 1,
        failures: (existing?.failures ?? 0) + 1,
        ...(failure === undefined ? {} : { lastFailure: failure }),
      };
      run = {
        ...base,
        attempts: [
          ...fold.run.attempts.filter(
            (attempt) => !(attempt.branchId === branchId && attempt.stepId === event.stepId),
          ),
          nextAttempt,
        ],
      };
      break;
    }
    case "wait.started": {
      waitRecords = foldWaitRecords(waitRecords, event, eventIndex);
      run = { ...base, awaitBranchActivity: false };
      break;
    }
    case "wait.satisfied":
    case "wait.failed": {
      waitRecords = foldWaitRecords(waitRecords, event, eventIndex);
      const waitKey = waitEventKey(event);
      const branchId = waitEventBranchId(event);
      const resolvedWaitId = payloadString(payload, "waitId");
      run = {
        ...base,
        branches: clearResolvedBranchWait(
          fold.run.branches,
          branchId,
          waitKey,
          resolvedWaitId,
          event.stepId,
          event.type,
        ),
      };
      break;
    }
    case "step.cancelled": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      waitRecords = foldWaitRecords(waitRecords, event, eventIndex);
      run = {
        ...base,
        attempts: closeAttempt(fold.run.attempts, branchId, event.stepId),
        branches: clearResolvedBranchWait(
          fold.run.branches,
          branchId,
          undefined,
          undefined,
          event.stepId,
          event.type,
        ),
      };
      break;
    }
    case "step.completed":
    case "step.failed": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      run = {
        ...base,
        attempts: closeAttempt(fold.run.attempts, branchId, event.stepId),
      };
      break;
    }
    default:
      run = base;
      break;
  }

  return { run, waitRecords, eventCount: eventIndex + 1, cycleStartIndex };
}

/** Fold an ordered event trail into the internal fold state. */
export function foldRunStateEvents(
  events: readonly Event[],
  initialState: RunState = emptyRunState(),
): RunStateFoldState {
  let fold = openRunStateFold(initialState);
  for (const event of events) {
    fold = reduceRunState(fold, event);
  }
  return fold;
}

/** Fold one event into the persistent internal fold state. Pure. */
export function reduceRunState(fold: RunStateFoldState, event: Event): RunStateFoldState {
  return foldRunStateEvent(fold, event);
}

/** Fold an ordered event trail and return both the state and derived wait views. */
export function deriveRunStateFold(
  events: readonly Event[],
  initialState: RunState = emptyRunState(),
): RunStateFold {
  const fold = foldRunStateEvents(events, initialState);
  const cancelled = fold.run.terminalKind === "cancelled";
  const waitingBranchIds = cancelled ? new Set<string>() : waitingBranchIdsOf(fold.run.branches);
  const currentRecords = cancelled
    ? []
    : currentWaitRecords(fold.waitRecords, fold.cycleStartIndex, waitingBranchIds);
  return {
    state: projectRunState(fold),
    pendingWaitEvents: cancelled ? [] : pendingWaitEventsFromRecords(fold.waitRecords),
    currentPendingWaitEvents: waitEventsFromRecords(currentRecords),
    ambiguities: waitAmbiguitiesFromRecords(fold.waitRecords),
    waitingBranchIds,
  };
}

/**
 * Fold an ordered event trail from an empty state. Reopen events start a new
 * lifecycle cycle; events from a superseded cycle never decide the current
 * status because the reopen resets terminal, wait, and branch-activity state.
 */
export function deriveRunState(
  events: readonly Event[],
  initialState: RunState = emptyRunState(),
): RunState {
  return projectRunState(foldRunStateEvents(events, initialState));
}
