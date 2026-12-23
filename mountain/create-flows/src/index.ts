// Deprecated compatibility alias for the renamed @mountain/flows package.
// Keep re-exporting the public workflow surface and ids for at least one minor.

export type {
  CreateFlowsWorkflowId,
  DeclaredWorkflowRouting,
  WorkflowRoute,
  WorkflowRoutes,
} from "@mountain/flows";
export {
  architectureCharter,
  grillItAway,
  takeItAway,
  workflows,
} from "@mountain/flows";
