import { isPlainObject } from "../../../json/json.js";

import type { WorkflowInvocationNode } from "./workflow.types.js";

/**
 * Guard for a node that invokes another workflow. Declared with the workflow
 * family: the node's shape and the workflow it invokes are mutually recursive,
 * and keeping the guard here keeps `authoring/step` from importing
 * `authoring/workflow` (the owner cycle this breaks).
 */
export function isWorkflowInvocationNode(value: unknown): value is WorkflowInvocationNode {
  return isPlainObject(value) && value.kind === "workflowInvocation";
}
