import type { Event } from "../../../contracts/events/events.types.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import type {
  BranchStatus,
  RunFailurePolicy,
  RunStateAttempt,
  RunStateBranch,
  TrackTerminalKind,
} from "../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../json/json.js";
import { isPlainObject } from "../../../json/json.js";
import type { ParallelFailurePolicy } from "../../authoring/step/step.js";

export function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

export function payloadNumber(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function isFailure(value: unknown): value is Failure {
  if (!isPlainObject(value)) return false;
  return typeof value.code === "string" && typeof value.message === "string";
}

export function parseBranchStatus(value: unknown): BranchStatus | undefined {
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

export function parseTerminalKind(value: unknown): TrackTerminalKind | undefined {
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

export function parseFailurePolicy(value: unknown): RunFailurePolicy | undefined {
  if (value === "fail-fast" || value === "all-settled" || value === "mixed") return value;
  return undefined;
}

export function branchFailurePolicyFold(
  current: RunFailurePolicy,
  policies: ReadonlyMap<string, RunFailurePolicy>,
): RunFailurePolicy {
  const distinct = new Set(policies.values());
  if (distinct.size > 1) return "mixed";
  if (distinct.size === 1) return [...distinct][0] ?? current;
  return current;
}

export function branchWaitFromPayload(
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

export function createImplicitBranch(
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

export function replaceBranch(
  branches: readonly RunStateBranch[],
  next: RunStateBranch,
): readonly RunStateBranch[] {
  const exists = branches.some((branch) => branch.branchId === next.branchId);
  return exists
    ? branches.map((branch) => (branch.branchId === next.branchId ? next : branch))
    : [...branches, next];
}

export function clearResolvedBranchWait(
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

export function closeAttempt(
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

export function waitingBranchIdsOf(branches: readonly RunStateBranch[]): ReadonlySet<string> {
  return new Set(
    branches.filter((branch) => branch.status === "waiting").map((branch) => branch.branchId),
  );
}

/**
 * A terminal cancellation finalizes every branch that did not already settle:
 * the fold reports `cancelled` and drops its waiting metadata. A later reopen
 * clears the terminal kind, so the underlying branch state becomes visible
 * again (old-run classification is unchanged).
 */
export function finalizedCancelledBranches(
  branches: readonly RunStateBranch[],
): readonly RunStateBranch[] {
  return branches.map((branch) => {
    if (branch.status === "done" || branch.status === "failed" || branch.status === "cancelled") {
      return branch;
    }
    const { wait: _wait, ...rest } = branch;
    return { ...rest, status: "cancelled" };
  });
}

type BranchSettlementSource = {
  readonly status: BranchStatus;
  readonly output?: PlainObject;
  readonly failure?: Failure;
  readonly message?: string;
};

/**
 * The single settlement rule for a branch handed to a parallel `.post` join:
 * all-settled joins always receive a `{ status, output|failure, message }`
 * record, while fail-fast joins receive only a completed branch's raw output.
 * Shared by the live scheduler, retry-plan reconstruction, and completed-history
 * replay so the three paths cannot drift.
 */
export function branchSettlementForJoin(
  branch: BranchSettlementSource,
  failurePolicy: ParallelFailurePolicy,
): PlainObject | undefined {
  if (failurePolicy === "all-settled") {
    return branchSettlementForSummary(branch);
  }
  return branch.status === "done" && branch.output !== undefined ? branch.output : undefined;
}

export function branchSettlementForSummary(branch: BranchSettlementSource): PlainObject {
  if (branch.status === "failed") {
    return {
      status: "failed",
      ...(branch.failure === undefined ? {} : { failure: branch.failure }),
      ...(branch.message === undefined ? {} : { message: branch.message }),
    };
  }

  return {
    status: branch.status,
    output: branch.output ?? {},
    ...(branch.message === undefined ? {} : { message: branch.message }),
  };
}
