import type { Event } from "../../../contracts/events/events.types.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import {
  type BranchStatus,
  RUN_STATE_SCHEMA_VERSION,
  type RunFailurePolicy,
  type RunState,
  type RunStateAttempt,
  type RunStateBranch,
  type TrackTerminalKind,
} from "../../../contracts/run-state/run-state.types.js";
import { isPlainObject } from "../../../json/json.js";
import { waitEventBranchId, waitEventKey } from "../events/events.js";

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

function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function payloadNumber(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isFailure(value: unknown): value is Failure {
  if (!isPlainObject(value)) return false;
  return typeof value.code === "string" && typeof value.message === "string";
}

function parseBranchStatus(value: unknown): BranchStatus | undefined {
  if (
    value === "queued" ||
    value === "running" ||
    value === "done" ||
    value === "failed" ||
    value === "waiting" ||
    value === "cancelled" ||
    value === "split"
  ) {
    return value;
  }
  return undefined;
}

function parseTerminalKind(value: unknown): TrackTerminalKind | undefined {
  if (
    value === "absoluteDone" ||
    value === "absoluteFail" ||
    value === "failure" ||
    value === "waiting" ||
    value === "cancelled"
  ) {
    return value;
  }
  return undefined;
}

function parseFailurePolicy(value: unknown): RunFailurePolicy | undefined {
  if (value === "fail-fast" || value === "all-settled" || value === "mixed") return value;
  return undefined;
}

function branchFailurePolicyFold(
  current: RunFailurePolicy,
  policies: ReadonlyMap<string, RunFailurePolicy>,
): RunFailurePolicy {
  const distinct = new Set(policies.values());
  if (distinct.size > 1) return "mixed";
  if (distinct.size === 1) return [...distinct][0] ?? current;
  return current;
}

function branchWaitFromPayload(
  payload: Record<string, unknown>,
  event: Event,
): RunStateBranch["wait"] | undefined {
  const nested = isPlainObject(payload.wait) ? payload.wait : payload;
  const waitId = payloadString(nested, "waitId");
  const stepId = payloadString(nested, "stepId") ?? event.stepId;
  if (waitId === undefined || stepId === undefined) return undefined;
  const artifactPaths = nested.artifactPaths;
  if (!isPlainObject(artifactPaths)) return undefined;
  const requestFile = artifactPaths.requestFile;
  const answerFile = artifactPaths.answerFile;
  if (typeof requestFile !== "string" || typeof answerFile !== "string") return undefined;
  const message = payloadString(nested, "message") ?? "";
  const kind = nested.kind === "input" || nested.kind === "check" ? nested.kind : undefined;
  const retryAfterSeconds = payloadNumber(nested, "retryAfterSeconds");
  return {
    stepId,
    waitId,
    ...(kind === undefined ? {} : { kind }),
    message,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    artifactPaths: { requestFile, answerFile },
  };
}

function createImplicitBranch(
  event: Event,
  branchId: string,
  status: BranchStatus,
): RunStateBranch {
  return {
    branchId,
    status,
    workflowId: event.workflowId,
    source: "",
    output: {},
    createdAt: event.timestamp,
    updatedAt: event.timestamp,
    latestStepIndex: 0,
  };
}

function replaceBranch(
  branches: readonly RunStateBranch[],
  next: RunStateBranch,
): readonly RunStateBranch[] {
  const exists = branches.some((branch) => branch.branchId === next.branchId);
  return exists
    ? branches.map((branch) => (branch.branchId === next.branchId ? next : branch))
    : [...branches, next];
}

function updatePendingWaitResolution(
  state: RunState,
  event: Event,
  branchId: string,
  waitKey: string | undefined,
): readonly RunState["pendingWaits"][number][] {
  const stepId = event.stepId;
  return state.pendingWaits.filter((wait) => {
    if (waitKey !== undefined && wait.waitKey === waitKey) return false;
    if (
      event.type === "step.cancelled" &&
      stepId !== undefined &&
      wait.stepId === stepId &&
      wait.branchId === branchId
    ) {
      return false;
    }
    return true;
  });
}

function clearResolvedBranchWait(
  branches: readonly RunStateBranch[],
  branchId: string,
  resolvedWaitKey: string | undefined,
  resolvedWaitId: string | undefined,
  resolvedStepId: string | undefined,
  eventType: Event["type"],
): readonly RunStateBranch[] {
  return branches.map((branch) => {
    if (branch.branchId !== branchId || branch.wait === undefined) return branch;
    if (eventType === "step.cancelled") {
      if (resolvedStepId === undefined || branch.wait.stepId !== resolvedStepId) return branch;
    } else if (resolvedWaitKey === undefined) {
      return branch;
    } else if (branch.wait.waitId !== resolvedWaitId) {
      // The key may instead be branch+answer-file; clear when the branch and
      // resolved wait identity point at this branch's wait step.
      if (branch.wait.stepId !== resolvedStepId) return branch;
    }
    const { wait: _wait, ...rest } = branch;
    return rest;
  });
}

function closeAttempt(
  attempts: readonly RunStateAttempt[],
  branchId: string,
  stepId: string | undefined,
): readonly RunStateAttempt[] {
  if (stepId === undefined) return attempts;
  return attempts.map((attempt) =>
    attempt.branchId === branchId && attempt.stepId === stepId
      ? { ...attempt, closed: true }
      : attempt,
  );
}

/**
 * Pending waits that survive a lifecycle reopen: only waits whose branch is
 * still folded as `waiting` (an unanswered parallel sibling kept parked across
 * another branch's continue). A wait on a root/resumed path is consumed by the
 * reopen and stays hidden, matching the current-cycle wait view.
 */
function pendingWaitsAcrossReopen(state: RunState): readonly RunState["pendingWaits"][number][] {
  const waitingBranchIds = new Set(
    state.branches.filter((branch) => branch.status === "waiting").map((branch) => branch.branchId),
  );
  return state.pendingWaits.filter((wait) => waitingBranchIds.has(wait.branchId));
}

/** Fold one event into the run state. Pure: returns a new state object. */
export function reduceRunState(state: RunState, event: Event): RunState {
  const payload = event.payload;
  const base: RunState = {
    ...state,
    lastEventId: event.id,
    lastEventTimestamp: event.timestamp,
    updatedAt: event.timestamp,
  };

  switch (event.type) {
    case "workflow.started": {
      return withDerivedStatus({
        ...base,
        runId: event.runId,
        workflowId: event.workflowId,
        terminalKind: undefined,
        terminalBranchId: undefined,
        terminalOutput: undefined,
        failure: undefined,
        pendingWaits: [],
        attempts: [],
        awaitBranchActivity: false,
        status: "running",
      });
    }
    case "workflow.resumed":
    case "workflow.retryStarted": {
      return withDerivedStatus({
        ...base,
        status: "running",
        terminalKind: undefined,
        terminalBranchId: undefined,
        terminalOutput: undefined,
        failure: undefined,
        pendingWaits: pendingWaitsAcrossReopen(state),
        awaitBranchActivity: true,
      });
    }
    case "workflow.completed": {
      const output = isPlainObject(payload.output) ? payload.output : undefined;
      const terminalBranch = state.branches.find(
        (branch) => branch.terminalKind === "absoluteDone",
      );
      return withDerivedStatus({
        ...base,
        terminalKind: "absoluteDone",
        ...(terminalBranch === undefined ? {} : { terminalBranchId: terminalBranch.branchId }),
        terminalOutput: output,
        failure: undefined,
        awaitBranchActivity: false,
      });
    }
    case "workflow.failed": {
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const absoluteFailureBranch = state.branches.find(
        (branch) => branch.terminalKind === "absoluteFail",
      );
      const failedBranch =
        absoluteFailureBranch ??
        [...state.branches]
          .reverse()
          .find(
            (branch) =>
              branch.status === "failed" &&
              branch.failure !== undefined &&
              failure !== undefined &&
              branch.failure.code === failure.code &&
              branch.failure.message === failure.message,
          );
      return withDerivedStatus({
        ...base,
        terminalKind: absoluteFailureBranch === undefined ? "failure" : "absoluteFail",
        ...(failedBranch === undefined ? {} : { terminalBranchId: failedBranch.branchId }),
        failure,
        terminalOutput: undefined,
        awaitBranchActivity: false,
      });
    }
    case "workflow.cancelled": {
      return withDerivedStatus({
        ...base,
        terminalKind: "cancelled",
        awaitBranchActivity: false,
      });
    }
    case "branch.created": {
      const branchId = payloadString(payload, "branchId");
      if (branchId === undefined) return base;
      const policy = parseFailurePolicy(payload.failurePolicy) ?? "fail-fast";
      const policyMap = new Map<string, RunFailurePolicy>(
        state.branches.map((branch) => [branch.branchId, state.failurePolicy]),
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
      return withDerivedStatus({
        ...base,
        branches: replaceBranch(state.branches, created),
        splitOccurred: state.splitOccurred || parentBranchId !== undefined,
        failurePolicy: branchFailurePolicyFold(state.failurePolicy, policyMap),
        awaitBranchActivity: false,
      });
    }
    case "branch.statusChanged": {
      const branchId = payloadString(payload, "branchId");
      if (branchId === undefined) return base;
      const existing =
        state.branches.find((branch) => branch.branchId === branchId) ??
        createImplicitBranch(event, branchId, "queued");
      const status = parseBranchStatus(payload.status) ?? existing.status;
      const terminalKind = parseTerminalKind(payload.terminalKind);
      const output = isPlainObject(payload.output) ? payload.output : undefined;
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const message = payloadString(payload, "message");
      const splitSource = payloadString(payload, "splitSource");
      const latestStepIndex = payloadNumber(payload, "latestStepIndex");
      const latestStepId = payloadString(payload, "latestStepId");
      const wait = branchWaitFromPayload(payload, event);
      // Only a waiting transition owns wait metadata: a later running/done/
      // failed/cancelled status clears the branch wait instead of letting a
      // stale snapshot resurrect it.
      const { wait: _wait, ...existingWithoutWait } = existing;
      const baseBranch: RunStateBranch =
        status === "waiting"
          ? { ...existing, status, output: output ?? existing.output, updatedAt: event.timestamp }
          : {
              ...existingWithoutWait,
              status,
              output: output ?? existing.output,
              updatedAt: event.timestamp,
            };
      const next: RunStateBranch = {
        ...baseBranch,
        ...(failure === undefined ? {} : { failure }),
        ...(message === undefined ? {} : { message }),
        ...(splitSource === undefined ? {} : { splitSource }),
        ...(payload.pendingPostJoin === true ? { pendingPostJoin: true } : {}),
        ...(latestStepIndex === undefined ? {} : { latestStepIndex }),
        ...(latestStepId === undefined ? {} : { latestStepId }),
        ...(terminalKind === undefined ||
        (terminalKind !== "absoluteDone" && terminalKind !== "absoluteFail")
          ? {}
          : { terminalKind }),
        ...(status !== "waiting" || wait === undefined ? {} : { wait }),
      };
      const pendingWaits =
        status === "waiting"
          ? state.pendingWaits
          : state.pendingWaits.filter((pending) => pending.branchId !== branchId);
      return withDerivedStatus({
        ...base,
        branches: replaceBranch(state.branches, next),
        pendingWaits,
        awaitBranchActivity: false,
      });
    }
    case "step.started": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      const existing =
        state.branches.find((branch) => branch.branchId === branchId) ??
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
          : state.attempts.find(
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
          ? state.attempts
          : [
              ...state.attempts.filter(
                (entry) =>
                  !(entry.branchId === attempt.branchId && entry.stepId === attempt.stepId),
              ),
              attempt,
            ];
      return withDerivedStatus({
        ...base,
        branches: replaceBranch(state.branches, next),
        attempts,
        awaitBranchActivity: false,
      });
    }
    case "step.attemptFailed": {
      if (event.stepId === undefined) return base;
      const branchId = payloadString(payload, "branchId") ?? "root";
      const failure = isFailure(payload.failure) ? payload.failure : undefined;
      const existing = state.attempts.find(
        (attempt) => attempt.branchId === branchId && attempt.stepId === event.stepId,
      );
      const nextAttempt: RunStateAttempt = {
        branchId,
        stepId: event.stepId,
        occurrence: existing?.occurrence ?? 1,
        failures: (existing?.failures ?? 0) + 1,
        ...(failure === undefined ? {} : { lastFailure: failure }),
      };
      return {
        ...base,
        attempts: [
          ...state.attempts.filter(
            (attempt) => !(attempt.branchId === branchId && attempt.stepId === event.stepId),
          ),
          nextAttempt,
        ],
      };
    }
    case "wait.started": {
      const waitKey = waitEventKey(event);
      if (waitKey === undefined && payloadString(payload, "waitId") === undefined) return base;
      const branchId = waitEventBranchId(event);
      const pending = {
        ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
        ...(payloadString(payload, "waitId") === undefined
          ? {}
          : { waitId: payloadString(payload, "waitId") }),
        branchId,
        ...(waitKey === undefined ? {} : { waitKey }),
        ...(payloadString(payload, "message") === undefined
          ? {}
          : { message: payloadString(payload, "message") }),
        ...(typeof payload.artifactPaths === "object" &&
        payload.artifactPaths !== null &&
        typeof (payload.artifactPaths as Record<string, unknown>).answerFile === "string"
          ? { answerFile: (payload.artifactPaths as Record<string, unknown>).answerFile as string }
          : {}),
      };
      // Same wait key or a restarted check wait on the same branch+step replaces the earlier pending record.
      const isRestartedCheckWait =
        payloadString(payload, "kind") === "check" && event.stepId !== undefined;
      const pendingWaits = [
        ...state.pendingWaits.filter(
          (wait) =>
            !(
              (waitKey !== undefined && wait.waitKey === waitKey) ||
              (isRestartedCheckWait && wait.branchId === branchId && wait.stepId === event.stepId)
            ),
        ),
        pending,
      ];
      return withDerivedStatus({
        ...base,
        pendingWaits,
        awaitBranchActivity: false,
      });
    }
    case "wait.satisfied":
    case "wait.failed": {
      const waitKey = waitEventKey(event);
      const branchId = waitEventBranchId(event);
      const resolvedWaitId = payloadString(payload, "waitId");
      return withDerivedStatus({
        ...base,
        pendingWaits: updatePendingWaitResolution(state, event, branchId, waitKey),
        branches: clearResolvedBranchWait(
          state.branches,
          branchId,
          waitKey,
          resolvedWaitId,
          event.stepId,
          event.type,
        ),
      });
    }
    case "step.cancelled": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      return withDerivedStatus({
        ...base,
        pendingWaits: updatePendingWaitResolution(state, event, branchId, undefined),
        attempts: closeAttempt(state.attempts, branchId, event.stepId),
        branches: clearResolvedBranchWait(
          state.branches,
          branchId,
          undefined,
          undefined,
          event.stepId,
          event.type,
        ),
      });
    }
    case "step.completed":
    case "step.failed": {
      const branchId = payloadString(payload, "branchId") ?? "root";
      return {
        ...base,
        attempts: closeAttempt(state.attempts, branchId, event.stepId),
      };
    }
    default:
      return base;
  }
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
  let state = initialState;
  for (const event of events) {
    state = reduceRunState(state, event);
  }
  return state;
}
