import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { isNodeError } from "../../../../json/json.js";

/** Lstat existence check that does not follow symlinks. */
export async function lstatIfExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return false;
    }
    throw error;
  }
}

/**
 * Newest modification time under an entry, computed recursively without
 * following symlinks. The entry itself and every visited descendant's lstat
 * mtime contribute; a symlink contributes its own lstat mtime and is not
 * traversed, so an unsafe link can never pull the walk outside the entry.
 */
export async function newestEntryMtimeMs(path: string): Promise<number> {
  const stats = await lstat(path);
  let newest = stats.mtimeMs;
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    return newest;
  }
  const children = await readdir(path);
  children.sort();
  for (const child of children) {
    const childNewest = await newestEntryMtimeMs(join(path, child));
    if (childNewest > newest) {
      newest = childNewest;
    }
  }
  return newest;
}
