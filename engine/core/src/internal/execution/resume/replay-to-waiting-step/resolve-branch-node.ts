import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isParallelNode, isStepNode } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode, type Workflow } from "../../../authoring/workflow/workflow.js";
import { matchPlannedBranch } from "../../../run-store/run-state/run-state.js";
import {
  rootInvocationContextForWorkflow,
  type WorkflowInvocationContext,
} from "../../continuation/continuation.js";
import {
  createReplayInvocationState,
  type ReplayInvocationState,
  settleReplayContinuation,
} from "../replay-completed-steps/replay-completed-steps.js";

export interface ResolvedBranchEntry {
  readonly node: ContinuationResult;
  readonly branchWorkflowContext: WorkflowInvocationContext;
  readonly entryState: ReplayInvocationState;
}

/**
 * Resolves the continuation node a persisted parallel branch resumes from when
 * the workflow's `start(...)` returns a parallel node or a continuation array
 * (the typical parallel-track shape for branch-scoped wait resumes), together
 * with the invocation-frame state that reaches the branch entry.
 *
 * Returns undefined when no node in the start tree matches the persisted
 * branchKey, so callers can fall back to the unresolvable (step-shaped) start.
 */
export async function resolveBranchNode<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly input: PlainObject;
  readonly branchId: string;
  /** Persisted branch identity key from branch.created. */
  readonly branchKey?: string;
}): Promise<
  | { readonly status: "success"; readonly resolved?: ResolvedBranchEntry }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  if (options.branchKey === undefined) {
    return { status: "success" };
  }
  const containerContext = rootInvocationContextForWorkflow(options.workflow);
  const startNode = options.workflow.start(options.input as TInput);
  const match = matchPlannedBranch(startNode, options.branchKey);
  if (match === undefined) {
    return { status: "success" };
  }
  const entry = await branchEntryState(match.node, containerContext);
  if (entry.status === "failure") {
    return entry;
  }
  return {
    status: "success",
    resolved: {
      node: entry.node,
      branchWorkflowContext: containerContext,
      entryState: entry.state,
    },
  };
}

/**
 * Builds the branch entry continuation and the invocation-frame state that
 * reaches it from a branch node's containing workflow context. A workflow
 * invocation branch descends into the invoked workflow's frame; a step branch
 * starts in the containing context with an empty frame stack.
 */
export async function branchEntryState(
  node: ContinuationResult,
  containerContext: WorkflowInvocationContext,
): Promise<
  | {
      readonly status: "success";
      readonly node: ContinuationResult;
      readonly state: ReplayInvocationState;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const state = createReplayInvocationState({ context: containerContext });
  if (isWorkflowInvocationNode(node)) {
    const settled = await settleReplayContinuation({ node, state });
    if (settled.status === "failure") {
      return settled;
    }
    return {
      status: "success",
      node: isStepNode(settled.node) ? settled.node : branchEntryNode(node),
      state,
    };
  }
  return { status: "success", node: branchEntryNode(node), state };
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
