export type WorkflowReference =
  | LegacyPackageWorkflowReference
  | BundleWorkflowReference
  | DirectWorkflowReference
  | SavedFlowWorkflowReference
  | PipeWorkflowReference;

interface LegacyPackageWorkflowReference {
  readonly kind: "legacy-package-export";
  readonly packageName: string;
  readonly exportName: string;
}

export interface BundleWorkflowReference {
  readonly kind: "bundle";
  readonly packageName: string;
  readonly workflowName: string;
  readonly exportName: string;
}

interface DirectWorkflowReference {
  readonly kind: "direct-file";
  readonly packageName: string;
  readonly exportName: string;
}

export interface SavedFlowWorkflowReference {
  readonly kind: "saved-flow";
  readonly name: string;
  readonly exportName: string;
}

export interface PipeWorkflowReference {
  readonly kind: "pipe";
  readonly refs: readonly string[];
  readonly exportName: "pipe";
}
