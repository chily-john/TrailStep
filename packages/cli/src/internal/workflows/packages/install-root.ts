import { homedir } from "node:os";
import { join } from "node:path";

import type {
  WorkflowPackageRegistryMetadata,
  WorkflowRegistryContext,
  WorkflowRegistryScope,
} from "../../workflow-vocabulary/workflow-vocabulary.js";

export function workflowPackageInstallRootForScope(
  scope: WorkflowRegistryScope,
  context: WorkflowRegistryContext,
): string {
  if (scope === "global") {
    return join(context.homeDir ?? homedir(), ".trailstep", "packages");
  }
  return context.projectRoot;
}

export function workflowPackageInstallRootForMetadata(
  metadata: WorkflowPackageRegistryMetadata,
  context: WorkflowRegistryContext,
): string {
  return workflowPackageInstallRootForScope(metadata.installScope, context);
}
