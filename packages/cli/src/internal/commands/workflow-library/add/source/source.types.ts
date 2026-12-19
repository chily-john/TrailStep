import type { authoring } from "@trailstep/core";
import type { PackageInstallSnapshot } from "../../../../packages/installer/installer.js";
import type { WorkflowPackageRegistryMetadata } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import type { InstalledNpmWorkflowPackage } from "../../../../workflows/packages/packages.js";
import type { BundleWorkflowSpecifier } from "../../../../workflows/resolution/resolution.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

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

type AddWorkflowSelectionPolicy = "prompt" | "all";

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
      readonly installSnapshot?: PackageInstallSnapshot;
    }
  | { readonly status: "cancelled" };
