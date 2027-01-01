import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { parseStorageCleanerRef, resolveDirectWorkflowSourcePath } from "@trailstep/core";

import {
  PackageManifestError,
  parseManifestTarget,
  readPackageManifestTarget,
  resolvePackageManifestPath,
} from "../../package-manifest/package-manifest.js";

export type CleanerResolutionErrorCode =
  | "cleaner_not_found"
  | "cleaner_manifest_invalid"
  | "cleaner_module_missing";

export class CleanerResolutionError extends Error {
  readonly code: CleanerResolutionErrorCode;

  constructor(code: CleanerResolutionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CleanerResolutionError";
    this.code = code;
  }
}

export interface ResolvedStorageCleanerModule {
  readonly ref: string;
  readonly modulePath: string;
  readonly exportName: string;
}

export interface ResolveStorageCleanerReferenceOptions {
  readonly projectRoot: string;
}

/**
 * Resolve one `<module-or-package>#<exportName>` cleaner ref to a concrete
 * module file and export name.
 *
 * Relative refs resolve direct source files or a local package directory's
 * `trailstep.cleaners` target against the project root. Package refs resolve
 * through the package manifest helper against project node_modules. `.tsx`
 * modules are rejected through the shared direct-source resolver.
 */
export async function resolveStorageCleanerReference(
  ref: string,
  options: ResolveStorageCleanerReferenceOptions,
): Promise<ResolvedStorageCleanerModule> {
  const parsedRef = parseStorageCleanerRef(ref);
  if (!parsedRef.ok) {
    throw new CleanerResolutionError(
      "cleaner_not_found",
      `Invalid storage cleaner ref ${ref}: ${parsedRef.reason}`,
    );
  }
  const separatorIndex = ref.indexOf("#");
  const modulePart = ref.slice(0, separatorIndex);
  const targetName = ref.slice(separatorIndex + 1);

  if (isRelativeModulePart(modulePart)) {
    return await resolveRelativeCleanerRef(ref, modulePart, targetName, options.projectRoot);
  }
  return await resolvePackageCleanerRef(ref, modulePart, targetName, options.projectRoot);
}

async function resolveRelativeCleanerRef(
  ref: string,
  modulePart: string,
  targetName: string,
  projectRoot: string,
): Promise<ResolvedStorageCleanerModule> {
  const candidate = resolve(projectRoot, modulePart);
  const packageJsonPath = basename(candidate) === "package.json" ? candidate : undefined;
  if (packageJsonPath !== undefined) {
    return await resolvePackageDirectoryCleaner(
      ref,
      modulePart,
      packageJsonPath,
      dirname(packageJsonPath),
      targetName,
    );
  }

  if (await isDirectory(candidate)) {
    const candidatePackageJson = join(candidate, "package.json");
    if (await fileExists(candidatePackageJson)) {
      return await resolvePackageDirectoryCleaner(
        ref,
        modulePart,
        candidatePackageJson,
        candidate,
        targetName,
      );
    }
  }

  const resolvedSource = resolveDirectWorkflowSourcePath(candidate);
  switch (resolvedSource.status) {
    case "found":
      return { ref, modulePath: resolvedSource.path, exportName: targetName };
    case "tsx-unsupported":
      throw new CleanerResolutionError(
        "cleaner_module_missing",
        `Unsupported storage cleaner source extension .tsx for ${resolvedSource.path}. Use .ts, .mts, .js, or .mjs.`,
      );
    case "file-not-found":
    case "source-not-found":
      throw new CleanerResolutionError(
        "cleaner_module_missing",
        `Storage cleaner module not found: ${resolvedSource.path}`,
      );
  }
}

async function resolvePackageCleanerRef(
  ref: string,
  packageName: string,
  targetName: string,
  projectRoot: string,
): Promise<ResolvedStorageCleanerModule> {
  let packageJsonPath: string;
  try {
    packageJsonPath = resolvePackageManifestPath(packageName, {
      cwd: projectRoot,
      packageRoot: projectRoot,
    });
  } catch (error) {
    if (error instanceof PackageManifestError) {
      throw new CleanerResolutionError(
        "cleaner_not_found",
        `Storage cleaner package not found: ${packageName}`,
        { cause: error },
      );
    }
    throw error;
  }
  return await resolvePackageDirectoryCleaner(
    ref,
    packageName,
    packageJsonPath,
    dirname(packageJsonPath),
    targetName,
  );
}

async function resolvePackageDirectoryCleaner(
  ref: string,
  packageName: string,
  packageJsonPath: string,
  packageDir: string,
  targetName: string,
): Promise<ResolvedStorageCleanerModule> {
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as unknown;
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) {
      throw new CleanerResolutionError(
        "cleaner_not_found",
        `Storage cleaner package manifest not found: ${packageJsonPath}`,
        { cause: error },
      );
    }
    throw new CleanerResolutionError(
      "cleaner_manifest_invalid",
      `Unable to read package manifest for storage cleaner ${ref}: ${packageJsonPath}`,
      { cause: error },
    );
  }

  const manifestPackageName = readManifestPackageName(packageJson) ?? packageName;
  let target: string;
  try {
    target = readPackageManifestTarget(packageJson, {
      packageName: manifestPackageName,
      section: "cleaners",
      targetName,
    });
  } catch (error) {
    if (error instanceof PackageManifestError) {
      if (error.code === "manifest_target_missing") {
        throw new CleanerResolutionError(
          "cleaner_not_found",
          `Storage cleaner target not found: ${targetName} in ${manifestPackageName}`,
          { cause: error },
        );
      }
      throw new CleanerResolutionError(
        "cleaner_manifest_invalid",
        `Invalid trailstep.cleaners manifest metadata for storage cleaner ${ref}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }

  let parsedTarget: { readonly modulePath: string; readonly exportName: string };
  try {
    parsedTarget = parseManifestTarget(target, {
      packageName: manifestPackageName,
      section: "cleaners",
      targetName,
      packageDir,
    });
  } catch (error) {
    if (error instanceof PackageManifestError) {
      throw new CleanerResolutionError(
        "cleaner_manifest_invalid",
        `Invalid storage cleaner manifest target for ${ref}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }

  const moduleCandidate = resolve(packageDir, parsedTarget.modulePath);
  const resolvedSource = resolveDirectWorkflowSourcePath(moduleCandidate);
  switch (resolvedSource.status) {
    case "found":
      return {
        ref,
        modulePath: resolvedSource.path,
        exportName: parsedTarget.exportName,
      };
    case "tsx-unsupported":
      throw new CleanerResolutionError(
        "cleaner_module_missing",
        `Unsupported storage cleaner source extension .tsx for ${resolvedSource.path}. Use .ts, .mts, .js, or .mjs.`,
      );
    case "file-not-found":
    case "source-not-found":
      throw new CleanerResolutionError(
        "cleaner_module_missing",
        `Storage cleaner module not found: ${resolvedSource.path}`,
      );
  }
}

function readManifestPackageName(packageJson: unknown): string | undefined {
  if (typeof packageJson !== "object" || packageJson === null) {
    return undefined;
  }
  const name = (packageJson as { readonly name?: unknown }).name;
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

function isRelativeModulePart(modulePart: string): boolean {
  return modulePart.startsWith("./") || modulePart.startsWith("../");
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function isNodeErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}
