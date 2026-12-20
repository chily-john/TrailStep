import type { TrailStepProviderManifest } from "@trailstep/core";
import type { LoadedProviderPackageDefinition } from "../../../../packages/providers/providers.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";

export type { TrailStepProviderManifest, TrailStepProviderRegistration } from "@trailstep/core";

export type LoadedProviderDefinition = Omit<LoadedProviderPackageDefinition, "manifest"> & {
  readonly manifest: TrailStepProviderManifest;
};

export interface ProviderReferrer {
  readonly scope: WorkflowRegistryScope;
  readonly path: string;
}
