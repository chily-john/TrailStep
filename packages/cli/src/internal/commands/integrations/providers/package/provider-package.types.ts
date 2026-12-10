import type { TrailStepProviderManifest } from "@trailstep/core";
import type { LoadedProviderPackageDefinition } from "../../../../packages/providers/provider-package-loader.js";
import type { WorkflowRegistryScope } from "../../../../workflows/registry/registry.js";

export type ProviderManifestWithStoredMetadata = TrailStepProviderManifest & {
  readonly environment?: {
    readonly required?: readonly string[];
    readonly optional?: readonly string[];
  };
  readonly hooks?: Record<string, unknown>;
};

export interface TrailStepProviderRegistration {
  readonly source:
    | { readonly type: "local-manifest"; readonly path: string }
    | { readonly type: "legacy-custom-provider" }
    | {
        readonly type: "npm" | "github" | "local-package";
        readonly packageName: string;
        readonly spec: string;
        readonly resolvedVersion?: string;
      };
  readonly manifest: ProviderManifestWithStoredMetadata;
}

export type LoadedProviderDefinition = Omit<LoadedProviderPackageDefinition, "manifest"> & {
  readonly manifest: ProviderManifestWithStoredMetadata;
};

export interface ProviderReferrer {
  readonly scope: WorkflowRegistryScope;
  readonly path: string;
}
