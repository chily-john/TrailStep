import { resolve } from "node:path";

import { isDirectWorkflowFileReference } from "@trailstep/core";

import { CliUsageError } from "../../command-contract/command-contract.js";
import type { BundleWorkflowReference, WorkflowReference } from "./workflow-reference.types.js";

export { isDirectWorkflowFileReference };

/**
 * Resolves the path part of a local workflow source (relative/absolute path,
 * optionally followed by `#exportName`) against the invocation cwd while
 * preserving the export suffix. Non-local sources are returned unchanged.
 */
export function resolveLocalWorkflowSourceRef(source: string, cwd: string): string {
  if (!isDirectWorkflowFileReference(source)) {
    return source;
  }

  const hashIndex = source.lastIndexOf("#");
  const pathRef = hashIndex > 0 ? source.slice(0, hashIndex) : source;
  const exportSuffix = hashIndex > 0 ? source.slice(hashIndex) : "";
  return `${resolve(cwd, pathRef)}${exportSuffix}`;
}
export type {
  BundleWorkflowReference,
  WorkflowReference,
} from "./workflow-reference.types.js";

export function parseWorkflowId(workflowId: string): WorkflowReference {
  const bundleRef = parseBundleWorkflowId(workflowId);
  if (bundleRef) {
    return bundleRef;
  }

  const separatorIndex = workflowId.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === workflowId.length - 1) {
    throw new CliUsageError(
      "Workflow id must include either package:workflowExport or package-or-path#workflowName.",
    );
  }
  return {
    kind: "legacy-package-export",
    packageName: workflowId.slice(0, separatorIndex),
    exportName: workflowId.slice(separatorIndex + 1),
  };
}

export function parseBundleWorkflowId(workflowId: string): BundleWorkflowReference | undefined {
  const separatorIndex = workflowId.lastIndexOf("#");
  if (separatorIndex === -1) {
    return undefined;
  }

  if (separatorIndex <= 0 || separatorIndex === workflowId.length - 1) {
    throw new CliUsageError(
      "Bundle workflow refs must use package-or-path#workflowName with both parts present.",
    );
  }

  const packageName = workflowId.slice(0, separatorIndex);
  const workflowName = workflowId.slice(separatorIndex + 1);
  return {
    kind: "bundle",
    packageName,
    workflowName,
    exportName: workflowName,
  };
}
