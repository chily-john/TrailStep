import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { type authoring, isPlainObject } from "@trailstep/core";
import {
  PackageManifestError,
  parseManifestTarget as parsePackageManifestTarget,
  readPackageManifestTarget,
  readPackageManifestTargets,
  resolvePackageManifestPath,
} from "../../project/package-manifest/package-manifest.js";
import { isWorkflow, type PackageJson, resolvePackageEntrypoint } from "../discovery/discovery.js";
import type { BundleWorkflowReference } from "../reference/reference.js";
import { listDirectWorkflowExports } from "./direct-file-resolver.js";
import { WorkflowResolutionError } from "./resolution-error.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

export interface LoadBundleWorkflowOptions {
  /** Invocation directory used for relative/absolute local bundle package paths. */
  readonly cwd: string;
  /** Project or package install root used to resolve package and node_modules refs. */
  readonly packageRoot: string;
}

export interface BundleWorkflowSpecifier {
  readonly packageName: string;
  readonly workflowName: string;
}

export interface ResolvedBundleWorkflow {
  readonly id: string;
  readonly workflow: Workflow;
  readonly workflowRef: BundleWorkflowReference;
}

interface PackageRootWorkflowExport {
  readonly name: string;
  readonly workflow: Workflow;
}

export async function loadBundleWorkflow(
  specifier: BundleWorkflowSpecifier,
  options: LoadBundleWorkflowOptions,
): Promise<ResolvedBundleWorkflow> {
  const packageJsonPath = resolveBundlePackageJsonPath(specifier.packageName, options);
  const packageDir = dirname(packageJsonPath);
  const packageJson = await readPackageJson(packageJsonPath, specifier.packageName);
  const workflows = readOptionalBundleWorkflowManifest(packageJson, specifier.packageName);
  if (workflows === undefined) {
    return loadPackageRootBundleWorkflow(specifier, packageJson, packageDir);
  }
  let target: string;
  try {
    target = readPackageManifestTarget(packageJson, {
      packageName: specifier.packageName,
      section: "workflows",
      targetName: specifier.workflowName,
    });
  } catch (error) {
    if (error instanceof PackageManifestError && error.code === "manifest_target_missing") {
      throw new WorkflowResolutionError(
        `Bundle manifest workflow key not found: ${specifier.workflowName} in ${specifier.packageName}`,
        { cause: error },
      );
    }
    if (error instanceof PackageManifestError && error.code === "manifest_target_invalid") {
      throw new WorkflowResolutionError(
        `Invalid bundle manifest target for ${specifier.packageName}#${specifier.workflowName}: expected <relative-module-path>#<exportName>.`,
        { cause: error },
      );
    }
    throw wrapManifestError(error, specifier.packageName);
  }

  const parsedTarget = parseManifestTarget(
    target,
    specifier.packageName,
    specifier.workflowName,
    packageDir,
  );
  const modulePath = resolve(packageDir, parsedTarget.modulePath);
  let workflowModule: Record<string, unknown>;

  try {
    workflowModule = (await importFileUrl(modulePath)) as Record<string, unknown>;
  } catch (error) {
    throw new WorkflowResolutionError(
      `Unable to import bundle workflow module: ${modulePath} from ${specifier.packageName}#${specifier.workflowName}`,
      { cause: error },
    );
  }

  const workflow = workflowModule[parsedTarget.exportName];
  if (!isWorkflow(workflow)) {
    throw new WorkflowResolutionError(
      `Invalid workflow export ${parsedTarget.exportName} in bundle manifest target ${target} for ${specifier.packageName}#${specifier.workflowName}`,
    );
  }

  return createResolvedBundleWorkflow(specifier, workflow, parsedTarget.exportName);
}

export async function hasBundleWorkflowManifest(
  packageName: string,
  options: LoadBundleWorkflowOptions,
): Promise<boolean> {
  try {
    const packageJsonPath = resolveBundlePackageJsonPath(packageName, options);
    const packageJson = await readPackageJson(packageJsonPath, packageName);
    return readOptionalBundleWorkflowManifest(packageJson, packageName) !== undefined;
  } catch {
    return false;
  }
}

export async function listBundleWorkflowNames(
  packageName: string,
  options: LoadBundleWorkflowOptions,
): Promise<readonly string[]> {
  const packageJsonPath = resolveBundlePackageJsonPath(packageName, options);
  const packageJson = await readPackageJson(packageJsonPath, packageName);
  const workflows = readOptionalBundleWorkflowManifest(packageJson, packageName);
  if (workflows !== undefined) {
    return Object.keys(workflows);
  }

  try {
    return (
      await listPackageRootWorkflowExports(packageName, packageJson, dirname(packageJsonPath))
    ).map((entry) => entry.name);
  } catch (error) {
    const staticWorkflowNames = await listStaticPackageRootWorkflowExportNames(
      packageJson,
      dirname(packageJsonPath),
      packageName,
    );
    if (staticWorkflowNames.length > 0) {
      return staticWorkflowNames;
    }
    throw error;
  }
}

function resolveBundlePackageJsonPath(
  packageName: string,
  options: LoadBundleWorkflowOptions,
): string {
  try {
    return resolvePackageManifestPath(packageName, {
      cwd: options.cwd,
      packageRoot: options.packageRoot,
    });
  } catch (error) {
    if (error instanceof PackageManifestError) {
      if (isLocalBundlePackageReference(packageName)) {
        const candidate = resolve(options.cwd, packageName, "package.json");
        throw new WorkflowResolutionError(
          `Unable to read bundle package manifest for ${packageName}: ${candidate}`,
          { cause: error },
        );
      }
      if (error.code === "package_not_found") {
        throw new WorkflowResolutionError(`Bundle package not found: ${packageName}`, {
          cause: error,
        });
      }
      throw new WorkflowResolutionError(
        `Unable to read bundle package manifest for ${packageName}`,
        { cause: error },
      );
    }
    throw error;
  }
}

function isLocalBundlePackageReference(packageName: string): boolean {
  return (
    packageName.startsWith("./") ||
    packageName.startsWith("../") ||
    packageName.startsWith(".\\") ||
    packageName.startsWith("..\\") ||
    isAbsolute(packageName) ||
    /^[A-Za-z]:[\\/]/u.test(packageName)
  );
}

async function readPackageJson(path: string, packageName: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    throw new WorkflowResolutionError(
      `Unable to read bundle package manifest for ${packageName}: ${path}`,
      {
        cause: error,
      },
    );
  }
}

async function loadPackageRootBundleWorkflow(
  specifier: BundleWorkflowSpecifier,
  packageJson: unknown,
  packageDir: string,
): Promise<ResolvedBundleWorkflow> {
  const workflowExports = await listPackageRootWorkflowExports(
    specifier.packageName,
    packageJson,
    packageDir,
  );
  const workflowExport = workflowExports.find((entry) => entry.name === specifier.workflowName);
  if (workflowExport === undefined) {
    throw new WorkflowResolutionError(
      `Bundle package root workflow export not found: ${specifier.workflowName} in ${specifier.packageName}. ${formatAvailablePackageRootWorkflowExports(workflowExports)}`,
    );
  }

  return createResolvedBundleWorkflow(specifier, workflowExport.workflow, workflowExport.name);
}

async function listPackageRootWorkflowExports(
  packageName: string,
  packageJson: unknown,
  packageDir: string,
): Promise<readonly PackageRootWorkflowExport[]> {
  const entrypointPath = resolvePackageEntrypointPath(packageJson, packageDir, packageName);
  let workflowModule: Record<string, unknown>;
  try {
    workflowModule = (await importFileUrl(entrypointPath)) as Record<string, unknown>;
  } catch (error) {
    throw new WorkflowResolutionError(
      `Unable to import bundle package entrypoint: ${entrypointPath} from ${packageName}`,
      { cause: error },
    );
  }

  const workflowExports = listDirectWorkflowExports(workflowModule);
  if (workflowExports.length === 0) {
    throw new WorkflowResolutionError(
      `Missing trailstep.workflows manifest metadata in bundle package: ${packageName}`,
    );
  }

  return workflowExports;
}

async function listStaticPackageRootWorkflowExportNames(
  packageJson: unknown,
  packageDir: string,
  packageName: string,
): Promise<readonly string[]> {
  const entrypointPath = resolvePackageEntrypointPath(packageJson, packageDir, packageName);
  const source = await readFile(entrypointPath, "utf8");
  return parseStaticEsmExportNames(source);
}

function parseStaticEsmExportNames(source: string): readonly string[] {
  const names = new Set<string>();
  for (const match of source.matchAll(/export\s*\{(?<exports>[^}]+)\}/gu)) {
    const exportsSource = match.groups?.exports;
    if (exportsSource === undefined) {
      continue;
    }
    for (const entry of exportsSource.split(",")) {
      const exportName = parseStaticExportListEntry(entry);
      if (exportName !== undefined) {
        names.add(exportName);
      }
    }
  }

  for (const match of source.matchAll(
    /export\s+(?:const|let|var|function|class)\s+(?<name>[A-Za-z_$][\w$]*)/gu,
  )) {
    const name = match.groups?.name;
    if (name !== undefined) {
      names.add(name);
    }
  }

  return [...names].sort((left, right) => left.localeCompare(right));
}

function parseStaticExportListEntry(entry: string): string | undefined {
  const trimmed = entry.trim();
  if (trimmed.length === 0 || trimmed.startsWith("type ")) {
    return undefined;
  }

  const aliasMatch = /\bas\s+(?<alias>[A-Za-z_$][\w$]*)$/u.exec(trimmed);
  if (aliasMatch?.groups?.alias !== undefined) {
    return aliasMatch.groups.alias;
  }

  const nameMatch = /^(?<name>[A-Za-z_$][\w$]*)$/u.exec(trimmed);
  return nameMatch?.groups?.name;
}

function resolvePackageEntrypointPath(
  packageJson: unknown,
  packageDir: string,
  packageName: string,
): string {
  if (!isPlainObject(packageJson)) {
    throw new WorkflowResolutionError(
      `Invalid package manifest for bundle package: ${packageName}`,
    );
  }

  const resolved = resolvePackageEntrypoint(packageJson as PackageJson, packageDir);
  if (resolved.explicit) {
    return resolvePackageRelativeEntrypoint(resolved.entrypoint, packageDir, packageName);
  }
  // No declared exports/module/main: the shared ./index.js fallback is only a
  // bundle entry when it exists; otherwise the package exposes no workflows.
  if (existsSync(resolved.path)) {
    return resolved.path;
  }
  throw new WorkflowResolutionError(
    `Missing trailstep.workflows manifest metadata in bundle package: ${packageName}`,
  );
}

function resolvePackageRelativeEntrypoint(
  entrypoint: string,
  packageDir: string,
  packageName: string,
): string {
  if (isAbsolute(entrypoint) || !entrypoint.startsWith(".")) {
    throw new WorkflowResolutionError(
      `Invalid package entrypoint for bundle package ${packageName}: expected a relative path.`,
    );
  }

  return resolve(packageDir, entrypoint);
}

async function importFileUrl(path: string): Promise<unknown> {
  return import(pathToFileURL(path).href);
}

function createResolvedBundleWorkflow(
  specifier: BundleWorkflowSpecifier,
  workflow: Workflow,
  exportName: string,
): ResolvedBundleWorkflow {
  return {
    id: `${specifier.packageName}#${specifier.workflowName}`,
    workflow,
    workflowRef: {
      kind: "bundle",
      packageName: specifier.packageName,
      workflowName: specifier.workflowName,
      exportName,
    },
  };
}

function formatAvailablePackageRootWorkflowExports(
  workflowExports: readonly PackageRootWorkflowExport[],
): string {
  if (workflowExports.length === 0) {
    return "Available workflow exports: none.";
  }

  return `Available workflow exports: ${workflowExports.map((entry) => entry.name).join(", ")}.`;
}

export function readBundleWorkflowManifest(
  packageJson: unknown,
  packageName: string,
): Record<string, string> {
  const workflows = readOptionalBundleWorkflowManifest(packageJson, packageName);
  if (workflows === undefined) {
    throw new WorkflowResolutionError(
      `Missing trailstep.workflows manifest metadata in bundle package: ${packageName}`,
    );
  }
  return workflows;
}

function readOptionalBundleWorkflowManifest(
  packageJson: unknown,
  packageName: string,
): Record<string, string> | undefined {
  if (!isPlainObject(packageJson)) {
    throw new WorkflowResolutionError(
      `Invalid package manifest for bundle package: ${packageName}`,
    );
  }

  const trailstep = packageJson.trailstep;
  if (trailstep === undefined) {
    return undefined;
  }
  if (!isPlainObject(trailstep) || !isPlainObject(trailstep.workflows)) {
    throw new WorkflowResolutionError(
      `Missing trailstep.workflows manifest metadata in bundle package: ${packageName}`,
    );
  }

  try {
    return { ...readPackageManifestTargets(packageJson, { packageName, section: "workflows" }) };
  } catch (error) {
    throw wrapManifestError(error, packageName);
  }
}

function wrapManifestError(error: unknown, packageName: string): unknown {
  if (!(error instanceof PackageManifestError)) {
    return error;
  }
  if (error.code === "manifest_missing") {
    return new WorkflowResolutionError(
      `Missing trailstep.workflows manifest metadata in bundle package: ${packageName}`,
      { cause: error },
    );
  }
  if (error.code === "manifest_target_invalid") {
    return new WorkflowResolutionError(
      `Invalid trailstep.workflows manifest metadata in bundle package: ${packageName}`,
      { cause: error },
    );
  }
  return error;
}

export interface ParsedManifestTarget {
  readonly modulePath: string;
  readonly exportName: string;
}

export function parseManifestTarget(
  target: string,
  packageName: string,
  workflowName: string,
  packageDir?: string,
): ParsedManifestTarget {
  try {
    return parsePackageManifestTarget(target, {
      packageName,
      section: "workflows",
      targetName: workflowName,
      ...(packageDir === undefined ? {} : { packageDir }),
    });
  } catch (error) {
    if (error instanceof PackageManifestError) {
      throw new WorkflowResolutionError(
        `Invalid bundle manifest target for ${packageName}#${workflowName}: expected <relative-module-path>#<exportName>.`,
        { cause: error },
      );
    }
    throw error;
  }
}
