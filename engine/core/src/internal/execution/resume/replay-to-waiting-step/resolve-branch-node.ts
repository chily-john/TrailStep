import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isParallelNode, isStepNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode, type Workflow } from "../../../authoring/workflow/workflow.js";
import { matchPlannedBranch } from "../../../run-store/run-state/run-state.js";

/**
 * Resolves the continuation node a persisted parallel branch resumes from when
 * the workflow's `start(...)` returns a parallel node or a continuation array
 * (the typical parallel-track shape for branch-scoped wait resumes).
 *
 * Returns undefined when no node in the start tree matches the persisted
 * branchKey, so callers can fall back to the unresolvable (step-shaped) start.
 */
export function resolveBranchNode<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly input: PlainObject;
  readonly branchId: string;
  /** Persisted branch identity key from branch.created. */
  readonly branchKey?: string;
}): ContinuationResult | undefined {
  if (options.branchKey === undefined) {
    return undefined;
  }
  const startNode = options.workflow.start(options.input as TInput);
  const match = matchPlannedBranch(startNode, options.branchKey);
  if (match === undefined) {
    return undefined;
  }
  return branchEntryNode(match.node);
}

/**
 * Branch entry continuation for a resolved branch node: a workflow invocation
 * branch descends into the invoked workflow's start continuation so replay
 * begins at the branch's first step; a step branch is itself the entry.
 */
export function branchEntryNode(node: ContinuationResult): ContinuationResult {
  if (isWorkflowInvocationNode(node)) {
    return resolveBranchEntry(node.workflow.start(node.input)) ?? node;
  }
  if (isStepNode(node)) {
    return node;
  }
  return resolveBranchEntry(node) ?? node;
}

/**
 * Resolves the branch entry continuation for a branch whose boundary was
 * already consumed (e.g. the invoked workflow of a branch-scoped invocation).
 */
function resolveBranchEntry(node: ContinuationResult): ContinuationResult | undefined {
  if (isParallelNode(node) || Array.isArray(node)) {
    const children = isParallelNode(node) ? node.nodes : node;
    for (const child of children) {
      const resolved = resolveBranchEntry(child);
      if (resolved !== undefined) {
        return resolved;
      }
    }
    return undefined;
  }

  if (isWorkflowInvocationNode(node)) {
    const requestedBranchId = node.options?.branchId;
    if (requestedBranchId === undefined) {
      return undefined;
    }
    const invokedStart = node.workflow.start(node.input);
    return resolveBranchEntry(invokedStart);
  }

  if (isStepNode(node)) {
    return node;
  }

  return undefined;
}
