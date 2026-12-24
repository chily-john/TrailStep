import { accessSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { type authoring, isPlainObject, isRecord } from "@trailstep/core";

import { isWorkflow } from "./workflow-validator.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

export { isWorkflow } from "./workflow-validator.js";

export type PackageJson = {
  name?: string;
  main?: string;
  module?: string;
  exports?: unknown;
  keywords?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export interface DiscoveredWorkflow {
  readonly id: string;
  readonly packageName: string;
  readonly packageDir: string;
  readonly exportName: string;
  readonly workflow: Workflow;
}

export interface InstalledPackageManifest {
  readonly packageJsonPath: string;
  readonly packageDir: string;
  readonly packageJson: PackageJson & Record<string, unknown>;
}

export interface DiscoverWorkflowsOptions {
  /**
   * Project root whose package dependencies are discovered. Kept as `cwd` for
   * public API compatibility; internal CLI callsites pass the resolved project
   * root explicitly.
   */
  readonly cwd?: string;
}

export async function discoverWorkflows(
  options: DiscoverWorkflowsOptions = {},
): Promise<DiscoveredWorkflow[]> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const consumerPackageJson = await readConsumerPackageJson(join(cwd, "package.json"));
  const dependencyNames = Object.keys({
    ...consumerPackageJson.dependencies,
    ...consumerPackageJson.devDependencies,
  }).sort();
  const discovered: DiscoveredWorkflow[] = [];

  for (const dependencyName of dependencyNames) {
    const manifest = await resolveInstalledPackageManifest(dependencyName, cwd);
    if (!manifest || !isWorkflowPackage(manifest.packageJson)) {
      continue;
    }

    const { packageJsonPath, packageDir, packageJson } = manifest;
    const packageName = packageJson.name ?? dependencyName;
    const packageModule = await importPackage(packageJsonPath, packageJson);

    for (const [exportName, exportedValue] of Object.entries(packageModule)) {
      if (exportName === "default" || !isWorkflow(exportedValue)) {
        continue;
      }

      discovered.push({
        id: `${packageName}:${exportName}`,
        packageName,
        packageDir,
        exportName,
        workflow: exportedValue,
      });
    }
  }

  return discovered;
}

async function readPackageJson(path: string): Promise<PackageJson> {
  return JSON.parse(await readFile(path, "utf8")) as PackageJson;
}

/**
 * A directory without a `package.json` simply has no package-discovered workflows.
 *
 * Reading it strictly turned a missing/ignored config file into an unrelated ENOENT crash while
 * resolving the workflow ref (now reachable because unreadable scope configs are non-fatal).
 */
async function readConsumerPackageJson(path: string): Promise<PackageJson> {
  try {
    return await readPackageJson(path);
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

export async function resolveInstalledPackageManifest(
  packageName: string,
  cwd: string,
): Promise<InstalledPackageManifest | undefined> {
  const packageJsonPath = resolvePackageJson(packageName, cwd);
  if (packageJsonPath === undefined) {
    return undefined;
  }

  try {
    return {
      packageJsonPath,
      packageDir: dirname(packageJsonPath),
      packageJson: (await readPackageJson(packageJsonPath)) as PackageJson &
        Record<string, unknown>,
    };
  } catch {
    return undefined;
  }
}

function resolvePackageJson(packageName: string, cwd: string): string | undefined {
  const requireFromCwd = createRequire(resolve(cwd, "package.json"));

  try {
    return requireFromCwd.resolve(`${packageName}/package.json`);
  } catch {
    try {
      return findPackageJson(dirname(requireFromCwd.resolve(packageName)));
    } catch {
      const conventionalPackageJson = join(
        cwd,
        "node_modules",
        ...packageName.split("/"),
        "package.json",
      );
      try {
        accessSync(conventionalPackageJson);
        return conventionalPackageJson;
      } catch {
        return undefined;
      }
    }
  }
}

function findPackageJson(startDir: string): string | undefined {
  let currentDir = resolve(startDir);
  while (true) {
    const candidate = join(currentDir, "package.json");
    try {
      accessSync(candidate);
      return candidate;
    } catch {
      const parentDir = dirname(currentDir);
      if (parentDir === currentDir) {
        return undefined;
      }
      currentDir = parentDir;
    }
  }
}

function isWorkflowPackage(packageJson: PackageJson): boolean {
  return Array.isArray(packageJson.keywords) && packageJson.keywords.includes("trailstep-workflow");
}

async function importPackage(
  packageJsonPath: string,
  packageJson: PackageJson,
): Promise<Record<string, unknown>> {
  const entryPath = resolvePackageEntryFilePath(packageJson, dirname(packageJsonPath));

  return import(pathToFileURL(entryPath).href) as Promise<Record<string, unknown>>;
}

export interface ResolvedPackageEntrypoint {
  readonly entrypoint: string;
  readonly path: string;
  /** True when exports/module/main declared the entry; false for the index.js default. */
  readonly explicit: boolean;
}

/**
 * The one package-entrypoint fallback shared by workflow discovery and bundle
 * resolution: exports (`.` targets) > module > main > ./index.js.
 */
export function resolvePackageEntrypoint(
  packageJson: PackageJson,
  packageDir: string,
): ResolvedPackageEntrypoint {
  const declared =
    readPackageExportEntrypoint(packageJson.exports) ?? packageJson.module ?? packageJson.main;
  const entrypoint = declared ?? "./index.js";
  return { entrypoint, path: resolve(packageDir, entrypoint), explicit: declared !== undefined };
}

export function resolvePackageEntryFilePath(packageJson: PackageJson, packageDir: string): string {
  return resolvePackageEntrypoint(packageJson, packageDir).path;
}

/**
 * The one package-exports entrypoint resolver shared with bundle resolution.
 * Follows the export condition order the Node ESM resolver uses for these
 * packages, including nested condition objects.
 */
function readPackageExportEntrypoint(exportsValue: unknown): string | undefined {
  if (typeof exportsValue === "string") {
    return exportsValue;
  }
  if (!isPlainObject(exportsValue)) {
    return undefined;
  }

  const dotExport = exportsValue["."];
  if (dotExport !== undefined) {
    return readPackageExportTarget(dotExport);
  }

  const keys = Object.keys(exportsValue);
  if (keys.some((key) => key.startsWith("."))) {
    return undefined;
  }

  return readPackageExportTarget(exportsValue);
}

function readPackageExportTarget(target: unknown): string | undefined {
  if (typeof target === "string") {
    return target;
  }
  if (!isPlainObject(target)) {
    return undefined;
  }

  for (const condition of ["import", "default", "node"] as const) {
    const conditionTarget = readPackageExportTarget(target[condition]);
    if (conditionTarget !== undefined) {
      return conditionTarget;
    }
  }

  return undefined;
}
