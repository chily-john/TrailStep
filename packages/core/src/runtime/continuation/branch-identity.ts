import type { ContinuationResult } from "../../internal/authoring/step/step.js";
import { isStepNode } from "../../internal/authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../internal/authoring/workflow/workflow.js";

/**
 * The branch-id stem for a continuation node. Scheduler branch identity and
 * branch-scoped wait resume both derive the same stem, so it lives with the
 * continuation family rather than in either caller.
 */
export function branchIdBaseForNode(node: ContinuationResult): string {
  const rawId = isWorkflowInvocationNode(node)
    ? node.workflow.id
    : isStepNode(node)
      ? node.config.id
      : "branch";
  return rawId.replaceAll(/[^A-Za-z0-9._-]/g, "-") || "branch";
}
