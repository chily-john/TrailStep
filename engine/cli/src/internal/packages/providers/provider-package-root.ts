import { resolve } from "node:path";

import type { TrailStepProviderRegistration, TrailStepProviderSource } from "@trailstep/core";
import type { CliCommandContext } from "../../command-contract/command-contract.js";
import { projectScope } from "../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../workflow-vocabulary/workflow-vocabulary.js";
import {
  installedPackageDirectoryPath,
  packageInstallRootForScope,
} from "../installer/installer.js";

/** Sources that can resolve to an installed package with executable exports. */
export type RegisteredPackageProviderSource = Extract<
  TrailStepProviderSource,
  { readonly type: "npm" | "github" | "local-package" }
>;

function isRegisteredPackageProviderSource(
  source: TrailStepProviderSource,
): source is RegisteredPackageProviderSource {
  return source.type === "npm" || source.type === "github" || source.type === "local-package";
}

/**
 * Resolve the package root for an already-registered package provider.
 *
 * A relative `local-package` spec resolves against the project root, never the
 * invocation directory, so a registration added from a nested directory keeps
 * working from anywhere in the project (AS6-10). npm/github installs live under
 * the global packages root for global registrations, otherwise under the
 * project root.
 */
export async function resolveRegisteredProviderPackageRoot(
  source: RegisteredPackageProviderSource,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<string> {
  const projectRoot = (await projectScope(context)).projectRoot;
  if (source.type === "local-package") {
    return resolve(projectRoot, source.spec);
  }

  const installRoot = packageInstallRootForScope(scope, {
    projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  return installedPackageDirectoryPath(installRoot, source.packageName);
}

/** Narrow a raw registration source without accepting local manifests/custom providers. */
export function registeredPackageSource(
  registration: TrailStepProviderRegistration,
): RegisteredPackageProviderSource | undefined {
  return isRegisteredPackageProviderSource(registration.source) ? registration.source : undefined;
}
