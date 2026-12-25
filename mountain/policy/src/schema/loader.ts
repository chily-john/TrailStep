/**
 * Consumer-loaded manifest configuration.
 *
 * A consumer project keeps its architecture manifest data in
 * `<root>/.mountain/arch.manifest.json` (JSON). The loader works from any
 * project root: no workspace import and no compile step is required.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArchRegistry } from "./manifest.js";
import { ManifestError } from "./manifest-error.js";
import { manifestSchemaVersionProblem, normalizeArchRegistry } from "./profile.js";

/** The consumer config directory inside a project root. */
export const MOUNTAIN_CONFIG_DIRECTORY = ".mountain";

/** The manifest file name inside the config directory. */
export const ARCH_MANIFEST_FILE = "arch.manifest.json";

export interface LoadArchRegistryOptions {
  readonly configDirectory?: string;
  readonly fileName?: string;
  /**
   * Explicit manifest file path. Relative paths resolve against the project
   * root; `resolveArchProjectLocation` uses its explicit `root` when given and
   * otherwise resolves against the invocation `start`.
   */
  readonly manifestPath?: string;
}

/** Explicit project-location overrides plus the default config path shape. */
export interface ResolveArchProjectOptions extends LoadArchRegistryOptions {
  /** Project root override; skips the upward config walk. */
  readonly root?: string;
}

/** The resolved project root and the manifest file it owns. */
export interface ArchProjectLocation {
  readonly root: string;
  readonly manifestPath: string;
}

export function archManifestPath(root: string, options: LoadArchRegistryOptions = {}): string {
  if (options.manifestPath !== undefined) {
    return path.resolve(root, options.manifestPath);
  }
  return path.join(
    root,
    options.configDirectory ?? MOUNTAIN_CONFIG_DIRECTORY,
    options.fileName ?? ARCH_MANIFEST_FILE,
  );
}

/**
 * Resolves the project root and manifest path for one invocation.
 *
 * Default: walk up from `start` until `<ancestor>/<configDirectory>/<fileName>`
 * exists. Explicit `root` skips the walk; explicit `manifestPath` wins for the
 * file and derives the root from the config-directory layout unless `root` is
 * also given. A relative `manifestPath` resolves against `root` when given,
 * otherwise against `start`. Absence fails loudly with every searched path.
 */
export function resolveArchProjectLocation(
  start: string,
  options: ResolveArchProjectOptions = {},
): ArchProjectLocation {
  const configDirectory = options.configDirectory ?? MOUNTAIN_CONFIG_DIRECTORY;
  const fileName = options.fileName ?? ARCH_MANIFEST_FILE;
  const explicitRoot = options.root === undefined ? undefined : path.resolve(start, options.root);

  if (options.manifestPath !== undefined) {
    const manifestBase = explicitRoot ?? start;
    const manifestPath = path.resolve(manifestBase, options.manifestPath);
    const manifestDirectory = path.dirname(manifestPath);
    const configDerivedRoot =
      path.basename(manifestDirectory) === configDirectory
        ? path.dirname(manifestDirectory)
        : manifestDirectory;
    return { root: explicitRoot ?? configDerivedRoot, manifestPath };
  }

  if (explicitRoot !== undefined) {
    return {
      root: explicitRoot,
      manifestPath: archManifestPath(explicitRoot, { configDirectory, fileName }),
    };
  }

  const origin = path.resolve(start);
  const searched: string[] = [];
  let current = origin;
  for (;;) {
    const candidate = archManifestPath(current, { configDirectory, fileName });
    searched.push(candidate);
    if (existsSync(candidate)) {
      return { root: current, manifestPath: candidate };
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new ManifestError(
    "manifest-not-found",
    `architecture manifest not found walking up from ${origin}; searched: ${searched.join(", ")}`,
    { origin, searchedPaths: searched },
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Reads and parses the manifest JSON; throws a loud error when missing/malformed. */
export function loadArchRegistry(
  root: string,
  options: LoadArchRegistryOptions = {},
): ArchRegistry {
  const filePath = archManifestPath(root, options);
  if (!existsSync(filePath)) {
    throw new ManifestError(
      "manifest-not-found",
      `architecture manifest not found at ${filePath}; create ${MOUNTAIN_CONFIG_DIRECTORY}/${ARCH_MANIFEST_FILE} with the project's architecture manifest data`,
      { manifestPath: filePath, searchedPaths: [filePath] },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ManifestError(
      "manifest-invalid-json",
      `architecture manifest at ${filePath} is not valid JSON: ${message}`,
      { manifestPath: filePath },
    );
  }
  if (!isRecord(parsed)) {
    throw new ManifestError(
      "manifest-invalid",
      `architecture manifest at ${filePath} must be a JSON object`,
      { manifestPath: filePath },
    );
  }
  const versionProblem = manifestSchemaVersionProblem(parsed.schemaVersion);
  if (versionProblem !== null) {
    throw new ManifestError(
      "manifest-validation-failed",
      `architecture manifest at ${filePath} is invalid: ${versionProblem.message}`,
      { manifestPath: filePath, problems: [versionProblem] },
    );
  }
  return deepFreeze(normalizeArchRegistry(parsed));
}
