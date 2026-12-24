/**
 * Shared workflow-registry vocabulary (scope, context and package metadata).
 *
 * This module is a leaf: it declares types only and imports nothing. Both the
 * registry implementation (`workflow-registry.ts`) and the workflow resolution
 * implementation (`workflow-resolution.ts`) depend on it, so neither has to
 * import the other.
 */

/** The one canonical TrailStep config/registry scope vocabulary. */
export type TrailStepScope = "local" | "project" | "global";

/** Internal migration alias for the canonical scope vocabulary. */
export type WorkflowRegistryScope = TrailStepScope;

export interface WorkflowRegistryContext {
  /** Project root that owns config and installed workflow packages (never the invocation cwd). */
  readonly projectRoot: string;
  readonly homeDir?: string;
}

export type WorkflowPackageSourceType = "npm" | "github";
export type WorkflowPackageInstallOwnership = "trailstep-installed" | "reused-existing" | "unknown";

export interface WorkflowPackageRegistryMetadata {
  readonly kind: "package";
  readonly sourceType: WorkflowPackageSourceType;
  readonly packageName: string;
  readonly requestedSpec: string;
  readonly requestedRange: string;
  readonly installScope: WorkflowRegistryScope;
  readonly targetRef: string;
  readonly workflowName: string;
  readonly exportName: string;
  readonly resolvedVersion?: string;
  readonly githubRef?: string;
  readonly installOwnership?: WorkflowPackageInstallOwnership;
}
