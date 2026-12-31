import { randomBytes } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import {
  assertNoSavedFlowCycles,
  assertSafeSavedFlowName,
  parseSavedFlowDescriptor,
  validateSavedFlowDescriptor,
} from "./descriptor.js";
import {
  type SavedFlowDescriptor,
  savedFlowExistsError,
  savedFlowInvalidError,
} from "./saved-flow-types.js";

const STORE_DIRECTORY = ".mountain/flows";
const JSON_SUFFIX = ".json";

export interface SavedFlowStoreEntry {
  readonly name: string;
  readonly path: string;
  readonly descriptor: SavedFlowDescriptor;
}

export interface SaveSavedFlowOptions {
  readonly force?: boolean;
}

export function savedFlowsDirectory(projectRoot: string): string {
  return join(resolve(projectRoot), ".mountain", "flows");
}

interface InspectedStore {
  readonly directory: string;
  readonly realDirectory: string;
}

export async function listSavedFlows(projectRoot: string): Promise<readonly SavedFlowStoreEntry[]> {
  const store = await inspectStoreDirectory(projectRoot, false);
  if (store === undefined) {
    return [];
  }

  let fileNames: string[];
  try {
    fileNames = await readdir(store.directory);
  } catch (error) {
    throw savedFlowInvalidError(
      `Saved flow store at ${STORE_DIRECTORY} could not be read: ${errorMessage(error)}`,
      { reason: "unreadable_store", path: STORE_DIRECTORY },
    );
  }

  const entries: SavedFlowStoreEntry[] = [];
  for (const fileName of fileNames.sort(compareText)) {
    if (!fileName.endsWith(JSON_SUFFIX)) {
      continue;
    }
    const name = fileName.slice(0, -JSON_SUFFIX.length);
    const path = join(store.directory, fileName);
    await assertRegularContainedEntry(store, path, fileName);
    assertSafeSavedFlowName(name, { filePath: path });
    entries.push(await readDescriptorEntry(path, name));
  }

  return entries.sort((left, right) => compareText(left.name, right.name));
}

/**
 * Validates that adding a (possibly proposed) saved flow to the project store
 * keeps the static saved-flow reference graph acyclic, including self and
 * multi-node cycles that pass through the proposed name.
 */
export async function assertSavedFlowSaveCycleFree(
  projectRoot: string,
  name: string,
  descriptor: SavedFlowDescriptor,
): Promise<void> {
  const entries = await listSavedFlows(projectRoot);
  const descriptors = new Map(entries.map((entry) => [entry.name, entry.descriptor] as const));
  descriptors.set(name, descriptor);
  assertNoSavedFlowCycles(descriptors);
}

export async function loadSavedFlow(
  projectRoot: string,
  name: string,
): Promise<SavedFlowStoreEntry | undefined> {
  const safeName = assertSafeSavedFlowName(name);
  const store = await inspectStoreDirectory(projectRoot, false);
  if (store === undefined) {
    return undefined;
  }

  const path = join(store.directory, `${safeName}.json`);
  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (nodeErrorCode(error) === "ENOENT") {
      return undefined;
    }
    throw savedFlowInvalidError(
      `Saved flow entry at ${path} could not be inspected: ${errorMessage(error)}`,
      { reason: "unreadable_entry", file: path, name: safeName },
    );
  }
  if (stat.isSymbolicLink()) {
    throw unsafeEntryError(path, safeName, "symlink_entry");
  }
  if (!stat.isFile()) {
    throw unsafeEntryError(path, safeName, "non_regular_entry");
  }
  await assertContainedRealPath(store, path, safeName, "entry_escape");
  return readDescriptorEntry(path, safeName);
}

export async function saveSavedFlow(
  projectRoot: string,
  name: string,
  rawDescriptor: unknown,
  options: SaveSavedFlowOptions = {},
): Promise<SavedFlowStoreEntry> {
  const safeName = assertSafeSavedFlowName(name);
  const descriptor = validateSavedFlowDescriptor(rawDescriptor, { name: safeName });
  const store = await inspectStoreDirectory(projectRoot, true);
  if (store === undefined) {
    throw savedFlowInvalidError("Saved flow store could not be created.", {
      reason: "unreadable_store",
      path: STORE_DIRECTORY,
    });
  }

  const destination = join(store.directory, `${safeName}.json`);
  let existing: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    existing = await lstat(destination);
  } catch (error) {
    if (nodeErrorCode(error) !== "ENOENT") {
      throw savedFlowInvalidError(
        `Saved flow target at ${destination} could not be inspected: ${errorMessage(error)}`,
        { reason: "unreadable_entry", file: destination, name: safeName },
      );
    }
  }
  if (existing !== undefined) {
    if (existing.isSymbolicLink()) {
      throw unsafeEntryError(destination, safeName, "symlink_target");
    }
    if (!existing.isFile()) {
      throw unsafeEntryError(destination, safeName, "non_regular_target");
    }
    if (options.force !== true) {
      throw savedFlowExistsError(safeName, destination);
    }
  }

  const serialized = `${JSON.stringify(descriptor, null, 2)}\n`;
  const temporary = join(store.directory, `.${safeName}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }

    if (options.force === true) {
      await rename(temporary, destination);
    } else {
      try {
        await link(temporary, destination);
      } catch (error) {
        if (nodeErrorCode(error) === "EEXIST") {
          throw savedFlowExistsError(safeName, destination);
        }
        throw error;
      }
      await unlink(temporary);
    }
  } catch (error) {
    await cleanupTempFile(temporary);
    if (isSavedFlowCommandError(error)) {
      throw error;
    }
    throw savedFlowInvalidError(
      `Saved flow "${safeName}" could not be written to ${destination}: ${errorMessage(error)}`,
      { reason: "save_failed", file: destination, name: safeName },
    );
  }

  return { name: safeName, path: destination, descriptor };
}

async function readDescriptorEntry(path: string, name: string): Promise<SavedFlowStoreEntry> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw savedFlowInvalidError(
      `Saved flow entry at ${path} could not be read: ${errorMessage(error)}`,
      { reason: "unreadable_entry", file: path, name },
    );
  }
  const descriptor = parseSavedFlowDescriptor(text, { name, filePath: path });
  return { name, path, descriptor };
}

async function inspectStoreDirectory(
  projectRoot: string,
  create: boolean,
): Promise<InspectedStore | undefined> {
  const root = resolve(projectRoot);
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch (error) {
    if (!create && nodeErrorCode(error) === "ENOENT") {
      return undefined;
    }
    throw savedFlowInvalidError(
      `Project root ${root} could not be resolved for saved flows: ${errorMessage(error)}`,
      { reason: "unreadable_store", path: root },
    );
  }

  const mountain = join(root, ".mountain");
  const directory = join(mountain, "flows");
  const mountainState = await inspectPathComponent(mountain, ".mountain", "directory", create);
  if (mountainState === "absent") {
    return undefined;
  }
  const flowsState = await inspectPathComponent(directory, STORE_DIRECTORY, "directory", create);
  if (flowsState === "absent") {
    return undefined;
  }

  let realDirectory: string;
  try {
    realDirectory = await realpath(directory);
  } catch (error) {
    throw savedFlowInvalidError(
      `Saved flow store at ${STORE_DIRECTORY} could not be resolved: ${errorMessage(error)}`,
      { reason: "unreadable_store", path: STORE_DIRECTORY },
    );
  }
  const expected = join(rootReal, ".mountain", "flows");
  if (realDirectory !== expected) {
    throw savedFlowInvalidError(
      `Saved flow store at ${STORE_DIRECTORY} resolves outside the project root.`,
      { reason: "store_escape", path: STORE_DIRECTORY },
    );
  }
  return { directory, realDirectory };
}

async function inspectPathComponent(
  path: string,
  label: string,
  kind: "directory",
  create: boolean,
): Promise<"absent" | "present"> {
  let stat: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (nodeErrorCode(error) !== "ENOENT") {
      throw savedFlowInvalidError(
        `Saved flow store path ${label} could not be inspected: ${errorMessage(error)}`,
        { reason: "unreadable_store", path: label },
      );
    }
  }
  if (stat === undefined) {
    if (!create) {
      return "absent";
    }
    try {
      await mkdir(path);
    } catch (error) {
      if (nodeErrorCode(error) !== "EEXIST") {
        throw savedFlowInvalidError(
          `Saved flow store path ${label} could not be created: ${errorMessage(error)}`,
          { reason: "store_create_failed", path: label },
        );
      }
    }
    try {
      stat = await lstat(path);
    } catch (error) {
      throw savedFlowInvalidError(
        `Saved flow store path ${label} could not be inspected after creation: ${errorMessage(error)}`,
        { reason: "unreadable_store", path: label },
      );
    }
  }
  if (stat.isSymbolicLink()) {
    throw savedFlowInvalidError(`Saved flow store path ${label} must not be a symbolic link.`, {
      reason: "symlink_store_path",
      path: label,
    });
  }
  if (kind === "directory" && !stat.isDirectory()) {
    throw savedFlowInvalidError(`Saved flow store path ${label} must be a directory.`, {
      reason: "store_not_directory",
      path: label,
    });
  }
  return "present";
}

async function assertRegularContainedEntry(
  store: InspectedStore,
  path: string,
  fileName: string,
): Promise<void> {
  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(path);
  } catch (error) {
    throw savedFlowInvalidError(
      `Saved flow entry at ${path} could not be inspected: ${errorMessage(error)}`,
      { reason: "unreadable_entry", file: path, name: fileName.slice(0, -JSON_SUFFIX.length) },
    );
  }
  const name = fileName.slice(0, -JSON_SUFFIX.length);
  if (stat.isSymbolicLink()) {
    throw unsafeEntryError(path, name, "symlink_entry");
  }
  if (!stat.isFile()) {
    throw unsafeEntryError(path, name, "non_regular_entry");
  }
  await assertContainedRealPath(store, path, name, "entry_escape");
}

async function assertContainedRealPath(
  store: InspectedStore,
  path: string,
  name: string,
  reason: string,
): Promise<void> {
  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch (error) {
    throw savedFlowInvalidError(
      `Saved flow entry at ${path} could not be resolved: ${errorMessage(error)}`,
      { reason: "unreadable_entry", file: path, name },
    );
  }
  if (!realPath.startsWith(`${store.realDirectory}${sep}`)) {
    throw unsafeEntryError(path, name, reason);
  }
}

function unsafeEntryError(path: string, name: string, reason: string): Error {
  return savedFlowInvalidError(
    `Saved flow entry at ${path} is not a safe regular file (${reason}).`,
    { reason, file: path, name },
  );
}

async function cleanupTempFile(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isSavedFlowCommandError(error: unknown): error is Error & { readonly code: string } {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof (error as { readonly code?: unknown }).code === "string" &&
    (error.name === "CliCommandError" ||
      (error as { readonly code: string }).code.startsWith("saved_flow_"))
  );
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
