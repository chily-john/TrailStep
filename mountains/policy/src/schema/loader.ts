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

/** The consumer config directory inside a project root. */
export const MOUNTAIN_CONFIG_DIRECTORY = ".mountain";

/** The manifest file name inside the config directory. */
export const ARCH_MANIFEST_FILE = "arch.manifest.json";

export interface LoadArchRegistryOptions {
  readonly configDirectory?: string;
  readonly fileName?: string;
}

export function archManifestPath(root: string, options: LoadArchRegistryOptions = {}): string {
  return path.join(
    root,
    options.configDirectory ?? MOUNTAIN_CONFIG_DIRECTORY,
    options.fileName ?? ARCH_MANIFEST_FILE,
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
    throw new Error(
      `architecture manifest not found at ${filePath}; create ${MOUNTAIN_CONFIG_DIRECTORY}/${ARCH_MANIFEST_FILE} with the project's architecture manifest data`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`architecture manifest at ${filePath} is not valid JSON: ${message}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`architecture manifest at ${filePath} must be a JSON object`);
  }
  return deepFreeze(parsed as unknown as ArchRegistry);
}
