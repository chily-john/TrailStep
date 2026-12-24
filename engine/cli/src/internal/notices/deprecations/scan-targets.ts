import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { isRecord } from "@trailstep/core";
import { packageInstallRootForMetadata } from "../../packages/installer/installer.js";
import { scopeLayout } from "../../project/scope/scope.js";
import type {
  TrailStepScope,
  WorkflowPackageRegistryMetadata,
} from "../../workflow-vocabulary/workflow-vocabulary.js";
import {
  discoverWorkflows,
  type InstalledPackageManifest,
  type PackageJson,
  resolveInstalledPackageManifest,
  resolvePackageEntryFilePath,
} from "../../workflows/discovery/discovery.js";
import {
  type BundleWorkflowReference,
  isDirectWorkflowFileReference,
  parseBundleWorkflowId,
} from "../../workflows/reference/reference.js";
import { listRegisteredWorkflowEntries } from "../../workflows/registry/registry.js";
import {
  hasBundleWorkflowManifest,
  parseManifestTarget,
  readBundleWorkflowManifest,
} from "../../workflows/resolution/resolution.js";

export interface DeprecationScanTarget {
  readonly sourceFile: string;
}

type DeprecationScanMode = "workflow-source" | "workflow-package-update";

export interface ResolveDeprecationScanTargetsOptions {
  readonly cwd: string;
  readonly homeDir?: string;
  readonly includeDiscovered?: boolean;
  readonly packageNames?: readonly string[];
  readonly scanMode?: DeprecationScanMode;
}

export async function resolveDeprecationScanTargets({
  cwd,
  homeDir,
  includeDiscovered = false,
  packageNames,
  scanMode = "workflow-source",
}: ResolveDeprecationScanTargetsOptions): Promise<readonly DeprecationScanTarget[]> {
  const sourceFiles = new Set<string>();
  const registeredEntries = await listRegisteredWorkflowEntries({ projectRoot: cwd, homeDir });

  for (const entry of registeredEntries) {
    await addSourceFilesForTarget(sourceFiles, {
      targetRef: entry.targetRef,
      workflowName: entry.name,
      packageMetadata: entry.packageMetadata,
      baseDir: baseDirForRegistryScope(entry.scope, cwd, homeDir),
      cwd,
      homeDir,
      packageNames,
      scanMode,
    });
  }

  if (includeDiscovered) {
    for (const workflow of await discoverWorkflows({ cwd }).catch(() => [])) {
      if (packageNames && !packageNames.includes(workflow.packageName)) {
        continue;
      }
      await addPackageSourceFile(sourceFiles, workflow.packageName, undefined, cwd, scanMode);
    }
  }

  return [...sourceFiles].map((sourceFile) => ({ sourceFile }));
}

interface AddSourceFilesForTargetOptions {
  readonly targetRef: string;
  readonly workflowName: string;
  readonly packageMetadata?: WorkflowPackageRegistryMetadata;
  readonly baseDir: string;
  readonly cwd: string;
  readonly homeDir?: string;
  readonly packageNames?: readonly string[];
  readonly scanMode: DeprecationScanMode;
}

async function addSourceFilesForTarget(
  sourceFiles: Set<string>,
  options: AddSourceFilesForTargetOptions,
): Promise<void> {
  if (options.packageMetadata !== undefined) {
    await addSourceFilesForPackageMetadata(sourceFiles, options.packageMetadata, {
      cwd: options.cwd,
      homeDir: options.homeDir,
      packageNames: options.packageNames,
      scanMode: options.scanMode,
    });
    return;
  }

  const normalizedTargetRef = normalizeRegistryTargetRef(options.targetRef, options.baseDir);
  if (isDirectWorkflowFileReference(normalizedTargetRef)) {
    const bundleRef = tryParseBundleWorkflowId(normalizedTargetRef);
    if (
      bundleRef !== undefined &&
      (await hasBundleWorkflowManifest(bundleRef.packageName, {
        cwd: options.baseDir,
        packageRoot: options.cwd,
      }))
    ) {
      if (options.packageNames && !options.packageNames.includes(bundleRef.packageName)) {
        return;
      }
      await addPackageSourceFile(
        sourceFiles,
        bundleRef.packageName,
        bundleRef.workflowName,
        options.cwd,
        options.scanMode,
      );
      return;
    }
    if (options.scanMode === "workflow-source") {
      const directSourceFile = resolveDirectSourceFile(normalizedTargetRef);
      if (directSourceFile !== undefined) {
        sourceFiles.add(directSourceFile);
      }
    }
    return;
  }

  const target = parseRegisteredPackageTarget(normalizedTargetRef, options.workflowName);
  if (target === undefined) {
    return;
  }
  if (options.packageNames && !options.packageNames.includes(target.packageName)) {
    return;
  }
  await addPackageSourceFile(
    sourceFiles,
    target.packageName,
    target.workflowName,
    options.cwd,
    options.scanMode,
  );
}

async function addSourceFilesForPackageMetadata(
  sourceFiles: Set<string>,
  metadata: WorkflowPackageRegistryMetadata,
  options: {
    readonly cwd: string;
    readonly homeDir?: string;
    readonly packageNames?: readonly string[];
    readonly scanMode: DeprecationScanMode;
  },
): Promise<void> {
  if (options.packageNames && !options.packageNames.includes(metadata.packageName)) {
    return;
  }

  const installRoot = packageInstallRootForMetadata(metadata, {
    projectRoot: options.cwd,
    homeDir: options.homeDir,
  });
  await addPackageSourceFile(
    sourceFiles,
    metadata.packageName,
    metadata.workflowName,
    installRoot,
    options.scanMode,
  );
}

function baseDirForRegistryScope(
  scope: TrailStepScope,
  projectRoot: string,
  homeDir: string | undefined,
): string {
  return scopeLayout(scope, {
    projectRoot,
    ...(homeDir === undefined ? {} : { homeDir }),
  }).scopeRoot;
}

function normalizeRegistryTargetRef(targetRef: string, baseDir: string): string {
  if (targetRef === "~") {
    return baseDir;
  }
  if (targetRef.startsWith("~/") || targetRef.startsWith("~\\")) {
    return resolve(baseDir, targetRef.slice(2));
  }
  if (isDirectWorkflowFileReference(targetRef) && !isAbsolute(targetRef)) {
    return resolve(baseDir, targetRef);
  }
  return targetRef;
}

function resolveDirectSourceFile(targetRef: string): string | undefined {
  if (!isDirectWorkflowFileReference(targetRef)) {
    return undefined;
  }
  const hashIndex = targetRef.lastIndexOf("#");
  const pathRef = hashIndex > 0 ? targetRef.slice(0, hashIndex) : targetRef;
  return resolve(pathRef);
}

function tryParseBundleWorkflowId(targetRef: string): BundleWorkflowReference | undefined {
  try {
    return parseBundleWorkflowId(targetRef);
  } catch {
    return undefined;
  }
}

interface RegisteredPackageTarget {
  readonly packageName: string;
  readonly workflowName?: string;
}

function parseRegisteredPackageTarget(
  targetRef: string,
  defaultWorkflowName: string,
): RegisteredPackageTarget | undefined {
  if (isDirectWorkflowFileReference(targetRef)) {
    return undefined;
  }

  const bundleRef = parseBundleWorkflowId(targetRef);
  if (bundleRef !== undefined) {
    return { packageName: bundleRef.packageName, workflowName: bundleRef.workflowName };
  }

  const legacyIndex = targetRef.lastIndexOf(":");
  if (legacyIndex > 0 && !isAbsolute(targetRef)) {
    return { packageName: targetRef.slice(0, legacyIndex), workflowName: defaultWorkflowName };
  }

  return { packageName: targetRef };
}

async function addPackageSourceFile(
  sourceFiles: Set<string>,
  packageName: string,
  workflowName: string | undefined,
  packageRoot: string,
  scanMode: DeprecationScanMode,
): Promise<void> {
  const manifest = await resolvePackageManifest(packageName, packageRoot);
  if (manifest === undefined) {
    return;
  }

  if (hasBundleWorkflowManifestInPackageJson(manifest.packageJson)) {
    for (const sourceFile of resolveBundleManifestSourceFilesForMode({
      packageJson: manifest.packageJson,
      packageDir: manifest.packageDir,
      packageName,
      workflowName,
      scanMode,
    })) {
      sourceFiles.add(sourceFile);
    }
    return;
  }

  sourceFiles.add(resolvePackageEntryFilePath(manifest.packageJson, manifest.packageDir));
}

async function resolvePackageManifest(
  packageName: string,
  cwd: string,
): Promise<InstalledPackageManifest | undefined> {
  if (!isLocalPackageReference(packageName)) {
    return resolveInstalledPackageManifest(packageName, cwd);
  }

  const packageDir = resolve(cwd, packageName);
  const packageJsonPath = resolve(packageDir, "package.json");
  try {
    return {
      packageJsonPath,
      packageDir,
      packageJson: JSON.parse(await readFile(packageJsonPath, "utf8")) as PackageJson &
        Record<string, unknown>,
    };
  } catch {
    return undefined;
  }
}

function isLocalPackageReference(packageName: string): boolean {
  return (
    packageName.startsWith("./") ||
    packageName.startsWith("../") ||
    packageName.startsWith(".\\") ||
    packageName.startsWith("..\\") ||
    isAbsolute(packageName) ||
    /^[A-Za-z]:[\\/]/u.test(packageName)
  );
}

function resolveBundleManifestSourceFilesForMode({
  packageJson,
  packageDir,
  packageName,
  workflowName,
  scanMode,
}: {
  readonly packageJson: Record<string, unknown>;
  readonly packageDir: string;
  readonly packageName: string;
  readonly workflowName: string | undefined;
  readonly scanMode: DeprecationScanMode;
}): readonly string[] {
  if (scanMode === "workflow-package-update") {
    return resolveBundleManifestSourceFiles(packageJson, packageDir, packageName);
  }

  const sourceFile = resolveBundleManifestSourceFile(
    packageJson,
    packageDir,
    packageName,
    workflowName,
  );
  return sourceFile === undefined ? [] : [sourceFile];
}

export async function resolveBundleWorkflowScanTargets(
  packageName: string,
  cwd: string,
): Promise<readonly DeprecationScanTarget[]> {
  const manifest = await resolvePackageManifest(packageName, cwd);
  if (manifest === undefined || !hasBundleWorkflowManifestInPackageJson(manifest.packageJson)) {
    return [];
  }
  return resolveBundleManifestSourceFiles(
    manifest.packageJson,
    manifest.packageDir,
    packageName,
  ).map((sourceFile) => ({ sourceFile }));
}

function resolveBundleManifestSourceFiles(
  packageJson: Record<string, unknown>,
  packageDir: string,
  packageName: string,
): readonly string[] {
  try {
    const workflows = readBundleWorkflowManifest(packageJson, packageName);
    return Object.entries(workflows).map(([workflowName, target]) =>
      resolve(packageDir, parseManifestTarget(target, packageName, workflowName).modulePath),
    );
  } catch {
    // Ignore malformed bundle manifests during deprecation preflight target discovery.
    return [];
  }
}

function resolveBundleManifestSourceFile(
  packageJson: Record<string, unknown>,
  packageDir: string,
  packageName: string,
  workflowName: string | undefined,
): string | undefined {
  if (workflowName === undefined) {
    return undefined;
  }

  try {
    const workflows = readBundleWorkflowManifest(packageJson, packageName);
    const target = workflows[workflowName];
    if (target === undefined) {
      return undefined;
    }
    return resolve(packageDir, parseManifestTarget(target, packageName, workflowName).modulePath);
  } catch {
    // Ignore malformed bundle manifests during deprecation preflight target discovery.
    return undefined;
  }
}

function hasBundleWorkflowManifestInPackageJson(packageJson: Record<string, unknown>): boolean {
  const trailstep = packageJson.trailstep;
  return isRecord(trailstep) && "workflows" in trailstep;
}
