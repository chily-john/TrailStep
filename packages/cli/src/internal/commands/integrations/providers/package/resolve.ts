import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { parseTrailStepProviderManifest, type TrailStepProviderManifest } from "@trailstep/core";

import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import {
  installedPackageDirectoryPath,
  installPackage,
  listInstalledPackageManifests,
  PackageInstallError,
  packageInstallRootForScope,
} from "../../../../packages/installer/installer.js";
import {
  loadProviderPackage,
  type ProviderPackageRef,
  parseProviderPackageRef,
} from "../../../../packages/providers/providers.js";
import { isNodeError, isRecord } from "../../../../project/config/config.js";
import { projectScope } from "../../../../project/scope/scope.js";
import type { WorkflowRegistryScope } from "../../../../workflow-vocabulary/workflow-vocabulary.js";
import type {
  LoadedProviderDefinition,
  TrailStepProviderRegistration,
} from "./provider-package.types.js";

export async function prepareProviderForAdd(
  source: string,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<
  LoadedProviderDefinition & { readonly source: TrailStepProviderRegistration["source"] }
> {
  const packageRef = (await localSourceExists(source, context))
    ? undefined
    : parseProviderPackageRef(source);
  if (packageRef === undefined) {
    const provider = await loadProviderDefinition(source, context);
    const absoluteSource = resolve(context.cwd, source);
    return {
      ...provider,
      source: provider.packageName
        ? {
            type: "local-package",
            packageName: provider.packageName,
            spec: absoluteSource,
            ...(provider.version === undefined ? {} : { resolvedVersion: provider.version }),
          }
        : { type: "local-manifest", path: absoluteSource },
    };
  }

  const installed = await installProviderPackage(packageRef, scope, context);
  const provider = await loadProviderPackage(installed.packageRoot);
  return {
    ...provider,
    source: {
      type: packageRef.sourceType,
      packageName: installed.packageName,
      spec: source,
      ...(provider.version === undefined ? {} : { resolvedVersion: provider.version }),
    },
  };
}

export async function loadProviderDefinition(
  source: string,
  context: CliCommandContext,
): Promise<LoadedProviderDefinition> {
  const fullPath = resolve(context.cwd, source);
  try {
    if ((await stat(fullPath)).isDirectory()) {
      return loadProviderPackage(fullPath) as Promise<LoadedProviderDefinition>;
    }
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw error;
    }
  }
  const manifest = await readLocalManifest(source, context);
  return {
    manifest,
    hooksPresent: isRecord(manifest.hooks) && Object.keys(manifest.hooks).length > 0,
  };
}

export async function inspectInstalledProviderPackage(
  source: string,
  context: CliCommandContext,
): Promise<LoadedProviderDefinition> {
  const packageRef = parseProviderPackageRef(source);
  if (packageRef?.packageName === undefined) {
    throw new CliUsageError(
      "trailstep providers inspect requires a local manifest path, local package directory, or npm package already present in node_modules.",
    );
  }
  const projectRoot = (await projectScope(context)).projectRoot;
  const packageRoot = installedPackageDirectoryPath(projectRoot, packageRef.packageName);
  try {
    await stat(packageRoot);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new CliUsageError(
        `Provider package ${source} is not installed. Run trailstep providers add ${source} --scope <scope> to install and register it.`,
      );
    }
    throw error;
  }
  return loadProviderPackage(packageRoot) as Promise<LoadedProviderDefinition>;
}

export async function localSourceExists(
  source: string,
  context: CliCommandContext,
): Promise<boolean> {
  try {
    await stat(resolve(context.cwd, source));
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

async function installProviderPackage(
  packageRef: ProviderPackageRef,
  scope: WorkflowRegistryScope,
  context: CliCommandContext,
): Promise<{ readonly packageRoot: string; readonly packageName: string }> {
  const projectRoot = (await projectScope(context)).projectRoot;
  const installedBefore =
    packageRef.packageName === undefined
      ? await listInstalledProviderPackageNames(scope, projectRoot, context)
      : [];
  let installed: Awaited<ReturnType<typeof installPackage>>;
  try {
    installed = await installPackage({
      scope,
      projectRoot,
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
      packageSpec: packageRef.requestedSpec,
      saveType: "dependencies",
      ...(context.packageCommandRunner === undefined
        ? {}
        : { packageCommandRunner: context.packageCommandRunner }),
    });
  } catch (error) {
    if (error instanceof PackageInstallError) {
      throw new CliUsageError(
        `Package install failed for ${packageRef.requestedSpec} with exit code ${error.exitCode}.${error.stderr ? `\n${error.stderr}` : ""}`,
      );
    }
    throw error;
  }
  const packageName =
    packageRef.packageName ??
    (await findInstalledProviderPackageName(installed.installRoot, installedBefore));
  return {
    packageName,
    packageRoot: installedPackageDirectoryPath(installed.installRoot, packageName),
  };
}

async function listInstalledProviderPackageNames(
  scope: WorkflowRegistryScope,
  projectRoot: string,
  context: CliCommandContext,
): Promise<readonly string[]> {
  const installRoot = packageInstallRootForScope(scope, {
    projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  return (await listInstalledPackageManifests(installRoot)).map(
    (candidate) => candidate.packageName,
  );
}

async function findInstalledProviderPackageName(
  installRoot: string,
  installedBefore: readonly string[],
): Promise<string> {
  const before = new Set(installedBefore);
  const installedAfter = (await listInstalledPackageManifests(installRoot)).map(
    (candidate) => candidate.packageName,
  );
  const added = installedAfter.filter((packageName) => !before.has(packageName));
  if (added.length === 1 && added[0] !== undefined) return added[0];
  if (installedAfter.length === 1 && installedAfter[0] !== undefined) return installedAfter[0];
  throw new CliUsageError(
    "Package install completed but provider package name could not be identified.",
  );
}

async function readLocalManifest(
  manifestPath: string,
  context: CliCommandContext,
): Promise<TrailStepProviderManifest> {
  const fullPath = resolve(context.cwd, manifestPath);
  let value: unknown;
  try {
    value = JSON.parse(await readFile(fullPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new CliUsageError(
        `Invalid provider manifest JSON at ${manifestPath}: ${error.message}`,
      );
    }
    throw error;
  }

  const diagnostics: string[] = [];
  const manifest = parseTrailStepProviderManifest("manifest", value, diagnostics);
  if (manifest === undefined || diagnostics.length > 0) {
    throw new CliUsageError(
      `Invalid provider manifest at ${manifestPath}:\n${diagnostics.join("\n")}`,
    );
  }
  return manifest;
}
