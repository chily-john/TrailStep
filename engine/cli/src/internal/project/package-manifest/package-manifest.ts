import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { isPlainObject } from "@trailstep/core";

/**
 * Generic package-manifest resolution shared by workflow bundle resolution and
 * storage cleaner resolution. This module owns the path/target grammar only;
 * it knows nothing about workflow or cleaner domain values.
 */

export type PackageManifestErrorCode =
  | "package_not_found"
  | "manifest_missing"
  | "manifest_target_missing"
  | "manifest_target_invalid";

export class PackageManifestError extends Error {
  readonly code: PackageManifestErrorCode;

  constructor(code: PackageManifestErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PackageManifestError";
    this.code = code;
  }
}

export interface ResolvePackageManifestPathOptions {
  /** Invocation directory for relative/absolute local package paths. */
  readonly cwd: string;
  /** Package install root for package and node_modules resolution; defaults to cwd. */
  readonly packageRoot?: string;
}

/**
 * Resolve one package manifest path from a local directory reference or a
 * package name. Local references resolve against `cwd`; package names resolve
 * against `packageRoot` (node_modules first, then Node resolution). Existence of
 * the manifest is verified so callers get a typed failure instead of a later
 * ENOENT.
 */
export function resolvePackageManifestPath(
  packageName: string,
  options: ResolvePackageManifestPathOptions,
): string {
  if (typeof packageName !== "string" || packageName.length === 0) {
    throw new PackageManifestError(
      "package_not_found",
      "Package not found: empty package reference.",
    );
  }
  if (isLocalPackageReference(packageName)) {
    const resolved = resolve(options.cwd, packageName);
    const candidate =
      basename(resolved) === "package.json" ? resolved : join(resolved, "package.json");
    if (existsSync(candidate)) {
      return candidate;
    }
    if (isDirectory(resolved)) {
      throw new PackageManifestError(
        "manifest_missing",
        `Package manifest not found: ${candidate}`,
      );
    }
    throw new PackageManifestError("package_not_found", `Package not found: ${packageName}`);
  }

  const packageParts = parsePackageNameParts(packageName);
  if (packageParts === undefined) {
    throw new PackageManifestError("package_not_found", `Package not found: ${packageName}`);
  }

  const root = resolve(options.packageRoot ?? options.cwd);
  const conventional = join(root, "node_modules", ...packageParts, "package.json");
  if (existsSync(conventional)) {
    return conventional;
  }

  const requireFromRoot = createRequire(join(root, "package.json"));
  try {
    const resolved = requireFromRoot.resolve(`${packageName}/package.json`);
    if (existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Package exports can hide package.json; fall through to the entrypoint walk.
  }
  try {
    const entrypoint = requireFromRoot.resolve(packageName);
    const discovered = findNearestPackageJson(dirname(entrypoint));
    if (discovered !== undefined) {
      return discovered;
    }
  } catch {
    // Fall through to the typed not-found failure.
  }
  throw new PackageManifestError("package_not_found", `Package not found: ${packageName}`);
}

export interface ReadPackageManifestSectionOptions {
  readonly packageName: string;
  readonly section: string;
}

/**
 * Read one `trailstep.<section>` target map from an already-parsed package
 * manifest. Wrong container types fail closed; absent metadata is
 * `manifest_missing` so callers can distinguish "no manifest" from "bad one".
 */
export function readPackageManifestTargets(
  packageJson: unknown,
  options: ReadPackageManifestSectionOptions,
): Readonly<Record<string, string>> {
  if (!isPlainObject(packageJson)) {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid package manifest for ${options.packageName}.`,
    );
  }
  const trailstep = packageJson.trailstep;
  if (trailstep === undefined) {
    throw new PackageManifestError(
      "manifest_missing",
      `Missing trailstep.${options.section} manifest metadata in package: ${options.packageName}`,
    );
  }
  if (!isPlainObject(trailstep)) {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid trailstep manifest metadata in package: ${options.packageName}`,
    );
  }
  const sectionValue = trailstep[options.section];
  if (sectionValue === undefined) {
    throw new PackageManifestError(
      "manifest_missing",
      `Missing trailstep.${options.section} manifest metadata in package: ${options.packageName}`,
    );
  }
  if (!isPlainObject(sectionValue)) {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid trailstep.${options.section} manifest metadata in package: ${options.packageName}`,
    );
  }
  const targets: Record<string, string> = {};
  for (const [key, value] of Object.entries(sectionValue)) {
    if (typeof value !== "string") {
      throw new PackageManifestError(
        "manifest_target_invalid",
        `Invalid trailstep.${options.section} manifest metadata in package: ${options.packageName}`,
      );
    }
    targets[key] = value;
  }
  return targets;
}

export interface ReadPackageManifestTargetOptions {
  readonly packageName: string;
  readonly section: string;
  readonly targetName: string;
}

/** Read one named target from `trailstep.<section>` with typed errors. */
export function readPackageManifestTarget(
  packageJson: unknown,
  options: ReadPackageManifestTargetOptions,
): string {
  const targets = readPackageManifestTargets(packageJson, {
    packageName: options.packageName,
    section: options.section,
  });
  const target = targets[options.targetName];
  if (target === undefined) {
    throw new PackageManifestError(
      "manifest_target_missing",
      `Manifest target not found: ${options.targetName} in ${options.packageName} trailstep.${options.section}`,
    );
  }
  if (target.length === 0) {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid manifest target for ${options.packageName}#${options.targetName}: expected <relative-module-path>#<exportName>.`,
    );
  }
  return target;
}

export interface ParsedPackageManifestTarget {
  readonly modulePath: string;
  readonly exportName: string;
}

export interface ParseManifestTargetOptions {
  readonly packageName: string;
  readonly section: string;
  readonly targetName: string;
  /** When supplied, relative targets that escape this package directory are rejected. */
  readonly packageDir?: string;
}

/**
 * Parse `<relative-module-path>#<exportName>`.
 *
 * Rejects missing/duplicate `#`, empty halves, absolute paths, URL schemes,
 * backslashes, `node_modules` segments and (when `packageDir` is supplied)
 * paths that escape the package directory.
 */
export function parseManifestTarget(
  target: string,
  options: ParseManifestTargetOptions,
): ParsedPackageManifestTarget {
  const invalid = (): never => {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid manifest target for ${options.packageName}#${options.targetName}: expected <relative-module-path>#<exportName>.`,
    );
  };
  if (typeof target !== "string" || target.length === 0) {
    return invalid();
  }
  const separatorIndex = target.indexOf("#");
  if (
    separatorIndex === -1 ||
    separatorIndex !== target.lastIndexOf("#") ||
    separatorIndex === 0 ||
    separatorIndex === target.length - 1
  ) {
    return invalid();
  }
  const modulePath = target.slice(0, separatorIndex);
  const exportName = target.slice(separatorIndex + 1);
  if (modulePath.length === 0 || exportName.length === 0) {
    return invalid();
  }
  if (hasWhitespaceOrControl(exportName)) {
    return invalid();
  }
  if (
    modulePath.startsWith("/") ||
    modulePath.startsWith("\\") ||
    /^[A-Za-z]:/u.test(modulePath) ||
    modulePath.includes("\\") ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(modulePath) ||
    !(modulePath.startsWith("./") || modulePath.startsWith("../"))
  ) {
    return invalid();
  }
  const segments = modulePath.split("/");
  if (segments.includes("node_modules")) {
    return invalid();
  }
  if (segments.includes("..")) {
    if (options.packageDir === undefined) {
      return invalid();
    }
  }
  if (options.packageDir !== undefined) {
    const resolved = resolve(options.packageDir, modulePath);
    const relativePath = relative(options.packageDir, resolved);
    if (
      relativePath.length === 0 ||
      relativePath === ".." ||
      relativePath.startsWith(`..${"/"}`) ||
      isAbsolute(relativePath)
    ) {
      return invalid();
    }
  }
  return { modulePath, exportName };
}

export interface ParsedDirectModuleRef {
  readonly moduleRef: string;
  readonly exportName?: string;
}

/**
 * Parse a direct module reference `<module-path>` or
 * `<module-path>#<exportName>`. Rejects empty halves, multiple `#` separators
 * and `node_modules` path segments. Absolute module paths remain valid for
 * direct workflow refs; cleaner refs enforce their stricter rank-0 grammar.
 */
export function parseDirectModuleRef(raw: string): ParsedDirectModuleRef {
  const invalid = (): never => {
    throw new PackageManifestError(
      "manifest_target_invalid",
      `Invalid direct module reference: ${raw}. Expected <module-path>[#<exportName>].`,
    );
  };
  if (typeof raw !== "string" || raw.length === 0) {
    return invalid();
  }
  if (hasControlCharacter(raw)) {
    return invalid();
  }
  const separatorIndex = raw.indexOf("#");
  if (separatorIndex === -1) {
    if (raw.split(/[\\/]/u).includes("node_modules")) {
      return invalid();
    }
    return { moduleRef: raw };
  }
  if (
    separatorIndex !== raw.lastIndexOf("#") ||
    separatorIndex === 0 ||
    separatorIndex === raw.length - 1
  ) {
    return invalid();
  }
  const moduleRef = raw.slice(0, separatorIndex);
  const exportName = raw.slice(separatorIndex + 1);
  if (
    moduleRef.length === 0 ||
    exportName.length === 0 ||
    hasWhitespaceOrControl(exportName) ||
    moduleRef.split(/[\\/]/u).includes("node_modules")
  ) {
    return invalid();
  }
  return { moduleRef, exportName };
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasWhitespaceOrControl(value: string): boolean {
  return /\s/u.test(value) || hasControlCharacter(value);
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

function parsePackageNameParts(packageName: string): readonly string[] | undefined {
  if (packageName.includes("\\") || hasControlCharacter(packageName)) {
    return undefined;
  }
  const parts = packageName.split("/");
  if (packageName.startsWith("@")) {
    if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
      return undefined;
    }
  } else if (parts.length !== 1 || (parts[0]?.length ?? 0) === 0) {
    return undefined;
  }
  if (parts.some((part) => part === "." || part === ".." || part === "node_modules")) {
    return undefined;
  }
  return parts;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function findNearestPackageJson(startDirectory: string): string | undefined {
  let current = resolve(startDirectory);
  while (true) {
    const candidate = join(current, "package.json");
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}
