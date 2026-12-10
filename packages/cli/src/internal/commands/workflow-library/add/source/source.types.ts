import type { Workflow } from "@trailstep/core";
import type { InstalledNpmWorkflowPackage } from "../../../../workflows/packages/installer.js";
import type { WorkflowPackageInstallSnapshot } from "../../../../workflows/packages/package-install-rollback.js";
import type { WorkflowPackageRegistryMetadata } from "../../../../workflows/registry/registry.js";
import type { BundleWorkflowSpecifier } from "../../../../workflows/resolution/bundle-resolver.js";

/**
 * A registry target produced by source resolution. Defined here (not with the
 * registration plan) because the resolver produces it and the registration
 * plan consumes it: this direction is the one that keeps the two leaves acyclic.
 */
export interface AddRegistryTarget {
  readonly targetRef: string;
  readonly workflow?: Workflow;
  readonly bundleSpecifier?: BundleWorkflowSpecifier;
  readonly bundleExportName?: string;
  readonly metadata?: WorkflowPackageRegistryMetadata;
}

export interface AddWorkflowCandidate extends AddRegistryTarget {
  readonly selectionName: string;
  readonly sourceKind: "bundle" | "direct";
}

export type AddWorkflowSelectionPolicy = "prompt" | "all";

export interface SourceResolutionArgs {
  readonly source: string;
  readonly workflow?: string;
  readonly selectionPolicy: AddWorkflowSelectionPolicy;
}

export type PreparedAddSource =
  | {
      readonly status: "ready";
      readonly source: string;
      readonly cwd: string;
      readonly installedPackage?: InstalledNpmWorkflowPackage;
      readonly installSnapshot?: WorkflowPackageInstallSnapshot;
    }
  | { readonly status: "cancelled" };
