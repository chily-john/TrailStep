import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";

/** The `providers` command's argv contract. */
export type ProviderCommandArgs =
  | { readonly action: "inspect"; readonly path: string }
  | { readonly action: "add"; readonly path: string; readonly scope?: WorkflowRegistryScope }
  | { readonly action: "list"; readonly scope?: WorkflowRegistryScope }
  | { readonly action: "show"; readonly provider?: string; readonly scope?: WorkflowRegistryScope }
  | { readonly action: "test"; readonly provider: string; readonly scope?: WorkflowRegistryScope }
  | { readonly action: "migrate"; readonly scope?: WorkflowRegistryScope }
  | {
      readonly action: "remove";
      readonly provider: string;
      readonly scope?: WorkflowRegistryScope;
    };
