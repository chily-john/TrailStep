/**
 * The workflow-registry vocabulary's front door.
 *
 * `workflow-vocabulary` is rank 0 because the types it declares are shape, not
 * one layer's private detail: the package layer, the workflow layer, agents,
 * notices and five command bands all name the same scope/context/metadata
 * vocabulary. Keeping it at rank 0 is what stops `packages → workflows` from
 * being an upward edge.
 *
 * This door exports exactly the five vocabulary names and nothing else. The
 * registry implementation's door (`workflows/registry/registry.ts`) no longer
 * re-exports them: one symbol, one public path (S-7).
 */
export type {
  TrailStepScope,
  WorkflowPackageInstallOwnership,
  WorkflowPackageRegistryMetadata,
  WorkflowPackageSourceType,
  WorkflowRegistryContext,
  WorkflowRegistryScope,
} from "./registry.types.js";
