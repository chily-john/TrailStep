import type { ContinuationResult } from "../../authoring/step/step.js";
import { isParallelNode, isStepNode } from "../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../authoring/workflow/workflow.js";

/**
 * The single branch-identity owner:
 *
 *   branchBase = sanitize(node.workflow.id | node.config.id | "branch")
 *   branchKey  = requestedBranchId ?? join(planPath, "/")
 *   branchId   = requestedBranchId ?? `${branchBase}-${ordinal}`
 *   ordinal    = lowest n >= 1 such that `${branchBase}-${n}` is not taken
 *
 * `planPath` is the child-index path from the workflow's start continuation
 * down to the branch node (`["0"]` for a plain start, `["0", "2"]` for the
 * third child of a parallel start).
 */

function branchBaseForNode(node: ContinuationResult): string {
  const rawId = isWorkflowInvocationNode(node)
    ? node.workflow.id
    : isStepNode(node)
      ? node.config.id
      : "branch";
  return rawId.replaceAll(/[^A-Za-z0-9._-]/g, "-") || "branch";
}

export function requestedBranchIdForNode(node: ContinuationResult): string | undefined {
  if (isWorkflowInvocationNode(node) && node.options?.branchId !== undefined) {
    return node.options.branchId;
  }
  if (isStepNode(node) && node.options?.branchId !== undefined) {
    return node.options.branchId;
  }
  return undefined;
}

/** The branch identity key: the explicit branch id, or the plan path join. */
export function branchKeyOf(node: ContinuationResult, planPath: readonly number[]): string {
  return requestedBranchIdForNode(node) ?? planPath.join("/");
}

/** The branch-id label for a node, allocating the lowest free ordinal. */
export function allocateBranchId(
  node: ContinuationResult,
  takenBranchIds: Iterable<string>,
): string {
  const requested = requestedBranchIdForNode(node);
  if (requested !== undefined) return requested;
  const taken = new Set(takenBranchIds);
  const base = branchBaseForNode(node);
  let ordinal = 1;
  while (taken.has(`${base}-${ordinal}`)) ordinal += 1;
  return `${base}-${ordinal}`;
}

export interface PlannedBranchMatch {
  readonly node: ContinuationResult;
  readonly planPath: readonly number[];
  readonly branchKey: string;
}

/**
 * Walks the start continuation tree once and returns the node whose plan path
 * (or explicit requested branch id) equals the recorded branch key. Repeated
 * step ids in parallel children are distinguished by planPath, which is unique
 * by construction, so two children with the same id never resolve to the same
 * node.
 */
export function matchPlannedBranch(
  start: ContinuationResult,
  branchKey: string,
  basePath: readonly number[] = [0],
): PlannedBranchMatch | undefined {
  const matches = collectPlannedBranches(start, basePath);
  return matches.find((match) => match.branchKey === branchKey);
}

function collectPlannedBranches(
  start: ContinuationResult,
  planPath: readonly number[] = [0],
): readonly PlannedBranchMatch[] {
  const matches: PlannedBranchMatch[] = [];
  const requested = requestedBranchIdForNode(start);
  if (requested !== undefined || isStepNode(start) || isWorkflowInvocationNode(start)) {
    matches.push({ node: start, planPath, branchKey: branchKeyOf(start, planPath) });
  }
  if (!isWorkflowInvocationNode(start)) {
    const children = childrenOf(start);
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (child === undefined) continue;
      const childPath = [...planPath, index];
      matches.push(...collectPlannedBranches(child, childPath));
    }
  }
  return matches;
}

function childrenOf(node: ContinuationResult): readonly ContinuationResult[] {
  if (Array.isArray(node)) {
    return node as readonly ContinuationResult[];
  }
  if (isParallelNode(node)) {
    return node.nodes;
  }
  if (
    typeof node === "object" &&
    node !== null &&
    "kind" in node &&
    (node as { readonly kind?: unknown }).kind === "parallel" &&
    "nodes" in node &&
    Array.isArray((node as { readonly nodes?: unknown }).nodes)
  ) {
    return (node as { readonly nodes: readonly ContinuationResult[] }).nodes;
  }
  return [];
}
