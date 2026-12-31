import type { authoring } from "@trailstep/core";
import type { WorkflowReference } from "../reference/reference.js";
import type { CompositionFailureContext } from "../saved-flows/saved-flows.js";

export type ResolvedWorkflow = authoring.Workflow<Record<string, unknown>, Record<string, unknown>>;

export interface ResolveWorkflowReferenceOptions {
  /** Invocation directory used ONLY for relative direct-file/bundle arguments. */
  readonly cwd: string;
  /** Explicit project root used to read config, the registry, discovery and packages. */
  readonly projectRoot: string;
  /** Explicit resolved user home root used for global config/registry/packages. */
  readonly homeDir: string;
  /**
   * Package resolution root override (for example a registered package's
   * install root). Defaults to the explicit project root.
   */
  readonly packageRoot?: string;
}

export interface ResolvedWorkflowReference {
  readonly id: string;
  readonly workflow: ResolvedWorkflow;
  readonly workflowRef: WorkflowReference;
  /** In-memory compiled stage map for composed flows; never persisted. */
  readonly composition?: CompositionFailureContext;
}
