import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isRecord } from "@trailstep/core";

import type { PackageCommandRunner } from "../../command-contract/command-contract.js";
import {
  installedPackageDirectoryPath,
  installPackage,
  listInstalledPackageManifests,
  PackageInstallError,
  packageInstallRootForScope,
  readInstalledPackageManifest,
} from "../../packages/installer/installer.js";
import type {
  WorkflowPackageInstallOwnership,
  WorkflowRegistryContext,
  WorkflowRegistryScope,
} from "../../workflow-vocabulary/workflow-vocabulary.js";
import type { ParsedWorkflowPackageRef } from "./reference.js";

export interface InstalledNpmWorkflowPackage {
  readonly sourceType: "npm" | "github";
  readonly packageName: string;
  readonly requestedSpec: string;
  readonly requestedRange: string;
  readonly installScope: WorkflowRegistryScope;
  readonly installRoot: string;
  readonly resolvedVersion?: string;
  readonly githubRef?: string;
  readonly installOwnership?: WorkflowPackageInstallOwnership;
}

export interface InstallNpmWorkflowPackageOptions extends WorkflowRegistryContext {
  readonly packageRef: ParsedWorkflowPackageRef;
  readonly scope: WorkflowRegistryScope;
  readonly packageCommandRunner?: PackageCommandRunner;
}

export class WorkflowPackageInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowPackageInstallError";
  }
}

export async function installNpmWorkflowPackage({
  packageRef,
  scope,
  projectRoot,
  homeDir,
  packageCommandRunner,
}: InstallNpmWorkflowPackageOptions): Promise<InstalledNpmWorkflowPackage> {
  const installRoot = packageInstallRootForScope(scope, { projectRoot, homeDir });
  const previousPackageNames =
    packageRef.sourceType === "github"
      ? await listInstalledPackageNames(installRoot)
      : new Set<string>();

  try {
    await installPackage({
      scope,
      projectRoot,
      homeDir,
      packageSpec: packageRef.requestedSpec,
      saveType: workflowPackageInstallSaveTypeForScope(scope),
      ...(packageCommandRunner === undefined ? {} : { packageCommandRunner }),
    });
  } catch (error) {
    if (error instanceof PackageInstallError) {
      throw new WorkflowPackageInstallError(error.message);
    }
    throw error;
  }

  const installedManifest = await readInstalledPackageManifestForRef(
    installRoot,
    packageRef,
    previousPackageNames,
  );
  const packageName = readInstalledPackageName(
    installedManifest,
    packageRef.sourceType === "npm" ? packageRef.packageName : undefined,
    packageRef.requestedSpec,
  );

  return {
    sourceType: packageRef.sourceType,
    packageName,
    requestedSpec: packageRef.requestedSpec,
    requestedRange: packageRef.requestedRange,
    installScope: scope,
    installRoot,
    ...(typeof installedManifest.version === "string"
      ? { resolvedVersion: installedManifest.version }
      : {}),
    ...(packageRef.sourceType === "github" ? { githubRef: packageRef.githubRef } : {}),
    installOwnership: "trailstep-installed",
  };
}

async function readInstalledPackageManifestForRef(
  installRoot: string,
  packageRef: ParsedWorkflowPackageRef,
  previousPackageNames: ReadonlySet<string>,
): Promise<Record<string, unknown>> {
  if (packageRef.sourceType === "npm") {
    return readInstalledWorkflowPackageManifest(installRoot, packageRef.packageName);
  }

  const dependencyPackageName = await readDependencyPackageNameForRequestedSpec(
    installRoot,
    packageRef.requestedSpec,
  );
  if (dependencyPackageName !== undefined) {
    return readInstalledWorkflowPackageManifest(installRoot, dependencyPackageName);
  }

  const candidates = await listInstalledPackageManifests(installRoot);
  const newCandidates = candidates.filter(
    (candidate) => !previousPackageNames.has(candidate.packageName),
  );
  const newWorkflowCandidates = newCandidates.filter((candidate) =>
    hasTrailStepWorkflowManifest(candidate.manifest),
  );
  if (newWorkflowCandidates.length === 1) {
    const candidate = newWorkflowCandidates[0];
    if (candidate !== undefined) {
      return candidate.manifest;
    }
  }
  if (newCandidates.length === 1) {
    const candidate = newCandidates[0];
    if (candidate !== undefined) {
      return candidate.manifest;
    }
  }

  const allWorkflowCandidates = candidates.filter((candidate) =>
    hasTrailStepWorkflowManifest(candidate.manifest),
  );
  if (allWorkflowCandidates.length === 1) {
    const candidate = allWorkflowCandidates[0];
    if (candidate !== undefined) {
      return candidate.manifest;
    }
  }

  throw new WorkflowPackageInstallError(
    candidates.length === 0
      ? `npm install completed but installed GitHub package manifest was not found for ${packageRef.requestedSpec}.`
      : `npm install completed but installed GitHub package for ${packageRef.requestedSpec} could not be identified. Ensure package.json records a dependency for ${packageRef.requestedSpec}.`,
  );
}

async function readDependencyPackageNameForRequestedSpec(
  installRoot: string,
  requestedSpec: string,
): Promise<string | undefined> {
  const rootPackageJson = await readJsonObject(join(installRoot, "package.json"));
  for (const section of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ] as const) {
    const dependencies = rootPackageJson[section];
    if (!isRecord(dependencies)) {
      continue;
    }
    for (const [packageName, range] of Object.entries(dependencies)) {
      if (range === requestedSpec) {
        return packageName;
      }
    }
  }
  return undefined;
}

async function readInstalledWorkflowPackageManifest(
  installRoot: string,
  packageName: string,
): Promise<Record<string, unknown>> {
  const manifest = await readInstalledPackageManifest(installRoot, packageName);
  if (manifest !== undefined) {
    return manifest;
  }
  throw new WorkflowPackageInstallError(
    `npm install completed but installed package manifest was not found: ${join(
      installedPackageDirectoryPath(installRoot, packageName),
      "package.json",
    )}`,
  );
}

async function listInstalledPackageNames(installRoot: string): Promise<ReadonlySet<string>> {
  return new Set(
    (await listInstalledPackageManifests(installRoot)).map((candidate) => candidate.packageName),
  );
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  return isRecord(parsed) ? parsed : {};
}

function workflowPackageInstallSaveTypeForScope(
  scope: WorkflowRegistryScope,
): "dependencies" | "devDependencies" {
  return scope === "global" ? "dependencies" : "devDependencies";
}

function readInstalledPackageName(
  manifest: Record<string, unknown>,
  fallbackPackageName: string | undefined,
  requestedSpec: string,
): string {
  if (typeof manifest.name === "string" && manifest.name.trim().length > 0) {
    return manifest.name;
  }
  if (fallbackPackageName !== undefined) {
    return fallbackPackageName;
  }
  throw new WorkflowPackageInstallError(
    `npm install completed but installed package manifest for ${requestedSpec} does not declare a package name.`,
  );
}

function hasTrailStepWorkflowManifest(manifest: Record<string, unknown>): boolean {
  const trailstep = manifest.trailstep;
  return isRecord(trailstep) && isRecord(trailstep.workflows);
}
