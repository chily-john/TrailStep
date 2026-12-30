import type { Event } from "../../../../contracts/events/events.types.js";

/**
 * Build the event view `replayCompletedSteps` uses for a branch-scoped
 * resume. Ancestor branch events are kept (a branch created by a completed
 * step's `do` returning `parallel()/[]` can only be reconstructed by replaying
 * its ancestor steps), while other sibling branches' step/wait events are
 * dropped so they can never pair into this branch's replay walk (parallel
 * branches may reuse the same step ids). Sibling `step.started` events are
 * kept with synthetic step ids so the global `step.started` ordinal — and
 * therefore each replayed step's true step artifact index — is unchanged.
 * Events without a branchId (run-level or pre-split events) pass through
 * untouched.
 */
export function branchScopedReplayEvents(
  events: readonly Event[],
  branchId: string,
  options: { readonly includeAncestorBranches?: boolean } = {},
): readonly Event[] {
  const ancestorBranchIds =
    options.includeAncestorBranches === false
      ? new Set<string>()
      : readAncestorBranchIds(events, branchId);
  let foreignOrdinal = 0;
  const scoped: Event[] = [];
  for (const event of events) {
    const eventBranchId =
      typeof event.payload.branchId === "string" ? event.payload.branchId : undefined;
    if (
      eventBranchId === undefined ||
      eventBranchId === branchId ||
      ancestorBranchIds.has(eventBranchId)
    ) {
      scoped.push(event);
      continue;
    }
    if (event.type === "step.started") {
      foreignOrdinal += 1;
      scoped.push({ ...event, stepId: `__foreign_branch_${foreignOrdinal}__` } as Event);
    }
  }
  return scoped;
}

function readAncestorBranchIds(events: readonly Event[], branchId: string): ReadonlySet<string> {
  const parentByBranchId = readParentBranchIdMap(events);

  const ancestors = new Set<string>();
  let current = parentByBranchId.get(branchId);
  while (current !== undefined && !ancestors.has(current)) {
    ancestors.add(current);
    current = parentByBranchId.get(current);
  }
  return ancestors;
}

/**
 * Build the event view for reconstructing a branch's own split node from
 * completed history. Events from the branch and its ancestors (including the
 * completed sibling branches those ancestors joined) are kept so ancestor
 * post-join continuations replay with their real settlements; only branches
 * strictly descended from `branchId` are dropped so the walk stops at the
 * split node the branch itself produced. Dropped `step.started` events keep a
 * synthetic step id so global step artifact ordinals are unchanged.
 */
export function branchSplitReplayEvents(
  events: readonly Event[],
  branchId: string,
): readonly Event[] {
  const descendantBranchIds = readDescendantBranchIds(events, branchId);
  let foreignOrdinal = 0;
  const scoped: Event[] = [];
  for (const event of events) {
    const eventBranchId =
      typeof event.payload.branchId === "string" ? event.payload.branchId : undefined;
    if (eventBranchId === undefined || !descendantBranchIds.has(eventBranchId)) {
      scoped.push(event);
      continue;
    }
    if (event.type === "step.started") {
      foreignOrdinal += 1;
      scoped.push({ ...event, stepId: `__foreign_branch_${foreignOrdinal}__` } as Event);
    }
  }
  return scoped;
}

function readParentBranchIdMap(events: readonly Event[]): ReadonlyMap<string, string | undefined> {
  const parentByBranchId = new Map<string, string | undefined>();
  for (const event of events) {
    if (event.type !== "branch.created") {
      continue;
    }
    const createdBranchId = event.payload.branchId;
    if (typeof createdBranchId !== "string") {
      continue;
    }
    const parentBranchId =
      typeof event.payload.parentBranchId === "string" ? event.payload.parentBranchId : undefined;
    parentByBranchId.set(createdBranchId, parentBranchId);
  }
  return parentByBranchId;
}

function readDescendantBranchIds(events: readonly Event[], branchId: string): ReadonlySet<string> {
  const parentByBranchId = readParentBranchIdMap(events);
  const descendants = new Set<string>();
  let added = true;
  while (added) {
    added = false;
    for (const [childBranchId, parentBranchId] of parentByBranchId) {
      if (childBranchId === branchId || descendants.has(childBranchId)) {
        continue;
      }
      if (
        parentBranchId === branchId ||
        (parentBranchId !== undefined && descendants.has(parentBranchId))
      ) {
        descendants.add(childBranchId);
        added = true;
      }
    }
  }
  return descendants;
}
