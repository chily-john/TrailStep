import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { isNodeError, isPlainObject } from "../../../json/json.js";
import { branchStatePath, globalStatePath, runStatePath } from "./paths.js";

/** Loose persisted JSON state document (runtime/author scratch state), not the folded `RunState` contract. */
export type JsonStateDocument = Record<string, unknown>;

export async function writeDocumentArtifact(
  dir: string,
  filename: string,
  content: string,
): Promise<string> {
  await mkdir(dir, { recursive: true });

  const documentPath = join(dir, filename);
  await writeFile(documentPath, content, "utf8");

  return documentPath;
}

export async function readJsonStateArtifact(path: string): Promise<JsonStateDocument> {
  try {
    const contents = await readFile(path, "utf8");
    const parsed: unknown = JSON.parse(contents);

    if (!isPlainObject(parsed)) {
      throw new Error("run state must be a JSON object");
    }

    return parsed;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return {};
    }

    throw error;
  }
}

/**
 * Serialize atomic writes per target path in-process. Concurrent writers of
 * one file (e.g. concurrent author state writes)
 * must not race their replace-renames: Windows rejects overlapping renames of
 * a single target with EPERM. Writes to different paths still run fully
 * concurrently.
 */
const pendingAtomicWrites = new Map<string, Promise<void>>();

function enqueueAtomicWrite(path: string, task: () => Promise<void>): Promise<void> {
  const previous = pendingAtomicWrites.get(path) ?? Promise.resolve();
  // `previous` is always a settled-OK tail (or a fresh resolve), so a failed
  // predecessor can neither skip nor fail the next writer; each caller only
  // observes its own task result.
  const result = previous.then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  pendingAtomicWrites.set(path, tail);
  void tail.then(() => {
    if (pendingAtomicWrites.get(path) === tail) {
      pendingAtomicWrites.delete(path);
    }
  });
  return result;
}

/** Codes where a failed replace-rename may be transient (Windows antivirus
 * scans, a competing replace, or a reader holding the target open) and worth
 * a bounded retry. */
const retryableRenameCodes: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
/**
 * A replace-rename on Windows fails with EPERM while ANY other process has the
 * target open without FILE_SHARE_DELETE - including the runtime's own wait
 * poller reading the answer file, and the dashboard's event reader. The
 * handle is released as soon as that read completes, so the rename is worth
 * retrying for a while: a short budget turns a normal concurrent read into a
 * hard write failure.
 */
const renameMaxAttempts = 8;
const renameBaseBackoffMs = 20;
const renameMaxBackoffMs = 250;

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (
        attempt >= renameMaxAttempts ||
        !isNodeError(error) ||
        !retryableRenameCodes.has(error.code ?? "")
      ) {
        throw error;
      }
      const backoff = Math.min(renameBaseBackoffMs * attempt, renameMaxBackoffMs);
      await new Promise((resolve) => {
        setTimeout(resolve, backoff);
      });
    }
  }
}

/**
 * Persist JSON durably: write to a unique tmp file in the same directory, then
 * rename over the target so concurrent readers only ever observe the previous
 * complete file or the new complete file, never a partial write. On success no
 * `*.tmp` file is left behind; on failure the tmp file is removed. Concurrent
 * calls for the same target are serialized in-process, and transient rename
 * failures are retried briefly before giving up.
 */
export async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await enqueueAtomicWrite(path, async () => {
    try {
      await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      await renameWithRetry(tempPath, path);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

export async function writeJsonStateArtifact(
  path: string,
  state: JsonStateDocument,
): Promise<void> {
  await atomicWriteJson(path, state);
}

/** Read the loose persisted state document at `state.json` (not the event-fold RunState). */
export async function readRunState(runDir: string): Promise<JsonStateDocument> {
  return await readJsonStateArtifact(runStatePath(runDir));
}

/** Write the loose persisted state document at `state.json` (not the event-fold RunState). */
export async function writeRunState(runDir: string, state: JsonStateDocument): Promise<void> {
  await writeJsonStateArtifact(runStatePath(runDir), state);
}

export async function readGlobalState(runDir: string): Promise<JsonStateDocument> {
  return await readJsonStateArtifact(globalStatePath(runDir));
}

export async function writeGlobalState(runDir: string, state: JsonStateDocument): Promise<void> {
  await writeJsonStateArtifact(globalStatePath(runDir), state);
}

export async function readBranchRunState(
  runDir: string,
  branchId: string,
): Promise<JsonStateDocument> {
  return await readJsonStateArtifact(branchStatePath(runDir, branchId));
}

export async function writeBranchRunState(
  runDir: string,
  branchId: string,
  state: JsonStateDocument,
): Promise<void> {
  await writeJsonStateArtifact(branchStatePath(runDir, branchId), state);
}
