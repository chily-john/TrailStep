import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import { create, Parser, type ReadEntry } from "tar";

const gunzipAsync = promisify(gunzip);

interface CollectedEntry {
  readonly header: ReadEntry;
  readonly content: Buffer;
}

interface ValidatedEntry {
  readonly path: string;
  readonly type: "file" | "directory";
  readonly content: Buffer;
}

/**
 * Writes one standard gzip-compressed tar payload for a run directory.
 *
 * Only regular files (with a single link) and directories are supported. Any
 * other entry type (symlink, hardlink with nlink > 1, device, FIFO, socket, or
 * other special file) fails the archive before any payload, manifest or hot-run
 * removal happens, so archival is lossless and can never silently drop data,
 * emit a tar link entry, or carry a link that escapes the run directory.
 * Entry names stay relative to `sourceDir`.
 */
export async function writeTarGzPayload(sourceDir: string, destinationPath: string): Promise<void> {
  const entries = await collectArchiveEntries(sourceDir);
  await create(
    {
      cwd: sourceDir,
      file: destinationPath,
      gzip: true,
      noDirRecurse: true,
      preservePaths: false,
    },
    entries,
  );
}

/**
 * Extracts one standard gzip-compressed tar payload into `targetDir`.
 *
 * The whole payload is gunzipped, parsed and path-safety validated before any
 * file is written, so a corrupt, truncated or hostile archive leaves no partial
 * extraction behind (the caller still owns staging cleanup). Only regular files
 * and directories whose paths stay inside `targetDir` are accepted; absolute
 * paths, `..`, empty/dot segments, duplicates, links and device/FIFO/other
 * entry types are rejected. `writeRestoreFile` is the test seam for injected
 * mid-restore failures.
 */
export async function extractTarGzPayload(
  payloadPath: string,
  targetDir: string,
  options: {
    readonly writeRestoreFile?: (target: string, data: Buffer) => Promise<void>;
  } = {},
): Promise<void> {
  const payload = await readFile(payloadPath);
  let tarBytes: Buffer;
  try {
    tarBytes = await gunzipAsync(payload);
  } catch (error) {
    throw new Error(`Archive payload is not a valid gzip archive: ${messageOf(error)}`, {
      cause: error,
    });
  }
  const entries = validateArchiveEntries(await readTarEntries(tarBytes));
  const targetRoot = resolve(targetDir);
  for (const entry of entries) {
    const target = resolve(targetRoot, entry.path);
    if (target === targetRoot || target.startsWith(`${targetRoot}${sep}`) === false) {
      throw new Error(`Archive entry escapes the restore directory: ${entry.path}`);
    }
    if (entry.type === "directory") {
      await mkdir(target, { recursive: true });
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    if (options.writeRestoreFile === undefined) {
      await writeFile(target, entry.content);
    } else {
      await options.writeRestoreFile(target, entry.content);
    }
  }
}

async function collectArchiveEntries(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function visit(dir: string): Promise<void> {
    const children = await readdir(dir, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      const target = join(dir, child.name);
      const archivePath = relative(root, target).split(sep).join("/");
      if (child.isDirectory()) {
        entries.push(archivePath);
        await visit(target);
      } else if (child.isFile()) {
        const stats = await lstat(target);
        if (stats.nlink > 1) {
          throw new Error(
            `Run directory contains an unsafe entry that cannot be archived: ${archivePath} (hardlink with ${stats.nlink} links).`,
          );
        }
        entries.push(archivePath);
      } else {
        const kind = child.isSymbolicLink()
          ? "symbolic link"
          : child.isFIFO()
            ? "FIFO"
            : child.isSocket()
              ? "socket"
              : child.isBlockDevice()
                ? "block device"
                : child.isCharacterDevice()
                  ? "character device"
                  : "special file";
        throw new Error(
          `Run directory contains an unsafe entry that cannot be archived: ${archivePath} (${kind}).`,
        );
      }
    }
  }
  await visit(root);
  return entries;
}

async function readTarEntries(tarBytes: Buffer): Promise<CollectedEntry[]> {
  const entries: CollectedEntry[] = [];
  const entryDone: Promise<void>[] = [];
  const parser = new Parser({
    strict: true,
    onReadEntry: (entry) => {
      const chunks: Buffer[] = [];
      entryDone.push(
        new Promise<void>((resolveEntry, rejectEntry) => {
          entry.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
          });
          entry.on("error", rejectEntry);
          entry.on("end", () => {
            entries.push({ header: entry, content: Buffer.concat(chunks) });
            resolveEntry();
          });
          entry.resume();
        }),
      );
    },
  });
  const parseDone = new Promise<void>((resolveParse, rejectParse) => {
    parser.on("end", resolveParse);
    parser.on("error", rejectParse);
  });
  try {
    parser.end(tarBytes);
    await parseDone;
    await Promise.all(entryDone);
  } catch (error) {
    await Promise.allSettled(entryDone);
    throw new Error(`Archive payload is not a valid tar archive: ${messageOf(error)}`, {
      cause: error,
    });
  }
  return entries;
}

function validateArchiveEntries(entries: readonly CollectedEntry[]): ValidatedEntry[] {
  const seenPaths = new Set<string>();
  const validated: ValidatedEntry[] = [];
  for (const { header, content } of entries) {
    const type =
      header.type === "Directory"
        ? ("directory" as const)
        : header.type === "File" || header.type === "OldFile" || header.type === "ContiguousFile"
          ? ("file" as const)
          : undefined;
    if (type === undefined) {
      throw new Error(
        `Archive contains an unsupported entry type (${header.type}) for ${header.path}.`,
      );
    }
    if (header.linkpath !== undefined && header.linkpath.length > 0) {
      throw new Error(`Archive contains an unsafe link entry for ${header.path}.`);
    }
    const path = validateArchiveEntryPath(header.path);
    if (seenPaths.has(path)) {
      throw new Error(`Archive contains a duplicate entry path: ${path}`);
    }
    seenPaths.add(path);
    validated.push({ path, type, content });
  }
  return validated;
}

function validateArchiveEntryPath(rawPath: string): string {
  const path = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  if (path.length === 0 || path === ".") {
    throw new Error("Archive contains an empty entry path.");
  }
  if (path.includes("\0") || path.includes("\\")) {
    throw new Error(`Archive entry path contains an unsafe character: ${rawPath}`);
  }
  if (path.startsWith("/") || /^[A-Za-z]:/u.test(path)) {
    throw new Error(`Archive entry path must not be absolute: ${rawPath}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new Error(`Archive entry path escapes the restore directory: ${rawPath}`);
  }
  return path;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
