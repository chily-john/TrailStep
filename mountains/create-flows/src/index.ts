// Deprecated compatibility alias for the renamed @mountains/flows package.
// Keep re-exporting the public workflow surface and ids for at least one minor.

export type {
  CreateFlowsWorkflowId,
  DeclaredWorkflowRouting,
  WorkflowRoute,
  WorkflowRoutes,
} from "@mountains/flows";
export {
  architectureCharter,
  grillItAway,
  takeItAway,
  workflows,
} from "@mountains/flows";
