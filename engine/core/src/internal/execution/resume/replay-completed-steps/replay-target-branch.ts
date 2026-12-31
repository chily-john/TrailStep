import type { Event } from "../../../../contracts/events/events.types.js";
import { branchKeyOf } from "../../../run-store/run-state/run-state.js";
import {
  type BranchContainer,
  type BranchRecord,
  type CompletedWalkContext,
  isStrictDescendantBranch,
  pairStepAttempts,
  readAttemptBranchId,
  registerParallelBranchNodes,
} from "./completed-history-support.js";
import type { ReplayInvocationState } from "./invocation-frame-replay.js";

export function resolveTargetBranch(options: {
  readonly events: readonly Event[];
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
  readonly targetStepId?: string;
  readonly targetBranchId?: string;
  readonly targetBranchKey?: string;
}): { readonly branchId?: string; readonly branchKey?: string } {
  const { branchRecords, targetBranchId, targetBranchKey, targetStepId } = options;
  let resolved: { readonly branchId?: string; readonly branchKey?: string } = {};
  if (targetBranchId !== undefined) {
    const record = branchRecords.get(targetBranchId);
    resolved =
      record === undefined
        ? {
            branchId: targetBranchId,
            ...(targetBranchKey === undefined ? {} : { branchKey: targetBranchKey }),
          }
        : {
            branchId: record.branchId,
            ...(record.branchKey === undefined
              ? targetBranchKey === undefined
                ? {}
                : { branchKey: targetBranchKey }
              : { branchKey: record.branchKey }),
          };
  } else if (targetBranchKey !== undefined) {
    for (const record of branchRecords.values()) {
      if (record.branchKey === targetBranchKey) {
        resolved = { branchId: record.branchId, branchKey: targetBranchKey };
        break;
      }
    }
    if (resolved.branchId === undefined) {
      resolved = { branchKey: targetBranchKey };
    }
  }
  if (resolved.branchId === undefined && targetStepId !== undefined) {
    resolved = latestAttemptBranchIdentity(options.events, branchRecords, targetStepId);
  }
  if (
    targetBranchId === undefined &&
    targetStepId !== undefined &&
    resolved.branchId !== undefined &&
    !branchSubtreeHasAttemptForStep(options.events, branchRecords, resolved.branchId, targetStepId)
  ) {
    const attemptIdentity = latestAttemptBranchIdentity(
      options.events,
      branchRecords,
      targetStepId,
    );
    if (attemptIdentity.branchId !== undefined) {
      resolved = attemptIdentity;
    }
  }
  return resolved;
}

function latestAttemptBranchIdentity(
  events: readonly Event[],
  branchRecords: ReadonlyMap<string, BranchRecord>,
  stepId: string,
): { readonly branchId?: string; readonly branchKey?: string } {
  let branchId: string | undefined;
  for (const attempt of pairStepAttempts(events)) {
    if (attempt.stepId !== stepId) continue;
    // The latest attempt for this step id decides the identity: an undecorated
    // latest attempt must not inherit an unrelated older attempt's branch
    // identity (duplicate step ids across parallel branches).
    branchId =
      (attempt.terminalEvent === undefined
        ? undefined
        : readAttemptBranchId(attempt.terminalEvent)) ?? readAttemptBranchId(attempt.startedEvent);
  }
  if (branchId === undefined) {
    return {};
  }
  const branchKey = branchRecords.get(branchId)?.branchKey;
  return { branchId, ...(branchKey === undefined ? {} : { branchKey }) };
}

function branchSubtreeHasAttemptForStep(
  events: readonly Event[],
  branchRecords: ReadonlyMap<string, BranchRecord>,
  branchId: string,
  stepId: string,
): boolean {
  return events.some((event) => {
    if (event.stepId !== stepId) return false;
    const eventBranchId = readAttemptBranchId(event);
    return (
      eventBranchId === branchId || isStrictDescendantBranch(eventBranchId, branchId, branchRecords)
    );
  });
}

export function isBranchTargetAncestor(options: {
  readonly branchId: string;
  readonly targetBranchId?: string;
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
}): boolean {
  const { targetBranchId, branchRecords } = options;
  if (targetBranchId === undefined) {
    return false;
  }
  return (
    options.branchId === targetBranchId ||
    isStrictDescendantBranch(targetBranchId, options.branchId, branchRecords)
  );
}

export function registerContainerChildren(options: {
  readonly container: BranchContainer;
  readonly basePath: readonly number[];
  readonly state: ReplayInvocationState;
  readonly context: CompletedWalkContext;
}): void {
  const { container, basePath, state, context } = options;
  registerParallelBranchNodes(container.children, basePath, context.branchNodes);
  container.children.forEach((child, index) => {
    const key = branchKeyOf(child, [...basePath, index]);
    context.branchContexts.set(key, state.current);
  });
}

export function attemptInWorkflowScope(
  event: Event,
  state: ReplayInvocationState,
  rootWorkflowId: string,
): boolean {
  if (state.frames.length === 0) {
    return true;
  }
  return event.workflowId === state.current.workflowId || event.workflowId === rootWorkflowId;
}
