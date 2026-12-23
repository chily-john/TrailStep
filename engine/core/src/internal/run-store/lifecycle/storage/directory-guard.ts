import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { errorMessage, isNodeError } from "../../../../json/json.js";

/**
 * Fail-closed container validation for storage lifecycle paths. Every container
 * directory (and destination parent chain) must be a real directory reached
 * through real directories: no component may be a symbolic link or a non-dir.
 * Missing components are reported distinctly so planners can treat them as
 * absent without ever treating a symlink as permission to traverse.
 */
export type DirectoryChainState = "ok" | "missing" | "unsafe";

export interface DirectoryChainInspection {
  readonly state: DirectoryChainState;
  readonly path: string;
  readonly message?: string;
}

export function unsafeContainerWarning(
  label: string,
  inspection: DirectoryChainInspection,
): string {
  return `Warning: skipping ${label}: ${inspection.message ?? inspection.path}`;
}

export async function inspectDirectoryChain(
  basePath: string,
  segments: readonly string[],
): Promise<DirectoryChainInspection> {
  let path = basePath;
  const candidates = [basePath];
  for (let index = 0; index < segments.length; index += 1) {
    path = join(basePath, ...segments.slice(0, index + 1));
    candidates.push(path);
  }
  for (const candidate of candidates) {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(candidate);
    } catch (error) {
      if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        return { state: "missing", path: candidate };
      }
      return {
        state: "unsafe",
        path: candidate,
        message: `could not inspect directory ${candidate}: ${errorMessage(error)}`,
      };
    }
    if (stats.isSymbolicLink()) {
      return {
        state: "unsafe",
        path: candidate,
        message: `directory ${candidate} is a symbolic link`,
      };
    }
    if (!stats.isDirectory()) {
      return {
        state: "unsafe",
        path: candidate,
        message: `path ${candidate} is not a directory`,
      };
    }
  }
  return { state: "ok", path: basePath };
}

/**
 * Verify an existing container chain. Returns "missing" when a component is
 * absent and throws when any component is a symlink, a non-directory, or
 * unreadable, so apply code can refuse without mutating through a bad path.
 */
export async function assertSafeDirectoryChain(
  basePath: string,
  segments: readonly string[],
): Promise<"ok" | "missing"> {
  const inspection = await inspectDirectoryChain(basePath, segments);
  if (inspection.state === "unsafe") {
    throw new Error(
      `Refusing storage lifecycle action through unsafe container: ${inspection.message ?? inspection.path}`,
    );
  }
  return inspection.state;
}

/**
 * Verify the base container and create any missing descendant directories one
 * component at a time. Every existing or concurrently created component is
 * re-inspected with lstat and refused if it is a symlink or non-directory, so
 * an EEXIST race that creates a symlink fails closed instead of being followed.
 */
export async function ensureRealDirectoryChain(
  basePath: string,
  segments: readonly string[],
): Promise<void> {
  const base = await inspectDirectoryChain(basePath, []);
  if (base.state !== "ok") {
    throw new Error(
      `Refusing storage lifecycle action: ${base.message ?? `storage root ${basePath} is missing`}`,
    );
  }
  let current = basePath;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (!(isNodeError(error) && error.code === "EEXIST")) {
        throw new Error(`Could not create storage container ${current}: ${errorMessage(error)}`);
      }
    }
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(current);
    } catch (error) {
      throw new Error(`Could not inspect storage container ${current}: ${errorMessage(error)}`);
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use symbolic link as storage container: ${current}`);
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing to use non-directory as storage container: ${current}`);
    }
  }
}
