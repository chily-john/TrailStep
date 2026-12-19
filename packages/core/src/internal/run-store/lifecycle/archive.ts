import { randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { errorMessage, isNodeError } from "../../../json/json.js";
import {
  ARCHIVE_MANIFEST_SCHEMA_VERSION,
  type ArchiveManifest,
  type ArchiveManifestProblem,
  type ArchiveManifestReadResult,
  type ArchiveManifestScan,
  archiveManifestEntryName,
  archiveManifestPath,
  archiveManifestRunIdFromEntry,
  archivePayloadPath,
  isArchiveManifestEntry,
  parseArchiveManifest,
  storageArchiveDir,
} from "../artifacts/artifacts.js";
import { RUNS_ROOT_STAGING_DIR_NAME } from "../run-store.js";
import { assessStorageEligibility, type StorageEligibilityAssessment } from "./eligibility.js";
import { pathExists, validateStorageRunId } from "./paths.js";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface ArchivePayload {
  readonly manifest: ArchiveManifest;
  readonly files: readonly { readonly path: string; readonly contentBase64: string }[];
}

export async function archiveRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
  readonly now?: Date;
  /** Test seam for failure injection; production uses `readDirectoryPayload`. */
  readonly readPayload?: (
    runDir: string,
  ) => Promise<readonly { readonly path: string; readonly contentBase64: string }[]>;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  const assessment = await assessStorageEligibility({ runDir });
  if (!assessment.eligible) {
    throw archiveIneligibilityError(options.runId, assessment, "not");
  }

  const files = await (options.readPayload ?? readDirectoryPayload)(runDir);

  // Revalidate immediately before the protective write/removal transition.
  // This narrows the window but does NOT solve TOCTOU; D5 owns atomic
  // exclusion between execution acquisition and destructive transitions.
  const boundaryAssessment = await assessStorageEligibility({ runDir });
  if (!boundaryAssessment.eligible) {
    throw archiveIneligibilityError(options.runId, boundaryAssessment, "no longer");
  }

  const manifest: ArchiveManifest = {
    schemaVersion: ARCHIVE_MANIFEST_SCHEMA_VERSION,
    runId: options.runId,
    archivedAt: (options.now ?? new Date()).toISOString(),
    sourceRunDir: runDir,
    ...(boundaryAssessment.workflowId === undefined
      ? {}
      : { workflowId: boundaryAssessment.workflowId }),
    ...(boundaryAssessment.lastTimestamp === undefined
      ? {}
      : { lastTimestamp: boundaryAssessment.lastTimestamp }),
    ...(boundaryAssessment.terminalState === undefined
      ? {}
      : { status: boundaryAssessment.terminalState }),
  };
  const payload: ArchivePayload = { manifest, files };
  await mkdir(storageArchiveDir(options.runsRoot), { recursive: true });
  await writeFileAtomic(
    archivePayloadPath(options.runsRoot, options.runId),
    await gzipAsync(JSON.stringify(payload)),
  );
  await writeFileAtomic(
    archiveManifestPath(options.runsRoot, options.runId),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  await rm(runDir, { recursive: true, force: true });
}

/**
 * Write one file via a same-directory temporary path and rename so a crash
 * mid-write leaves the previous complete file (or no file) rather than a torn
 * archive payload or manifest. The temporary path is removed on failure.
 */
async function writeFileAtomic(path: string, data: string | Buffer): Promise<void> {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Restores an archived run's historical files verbatim without creating any
 * new run artifact. A restored run is historical: a legacy archive must stay
 * classifiable from its own trail instead of being given synthetic state.
 */
export async function restoreArchivedRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
  /** Test seam for failure injection; production uses `writeFile`. */
  readonly writeRestoreFile?: (target: string, data: Buffer) => Promise<void>;
}): Promise<void> {
  const runDir = await validateStorageRunId(options.runsRoot, options.runId);
  const payloadPath = archivePayloadPath(options.runsRoot, options.runId);
  const manifestPath = archiveManifestPath(options.runsRoot, options.runId);
  if (await pathExists(runDir)) {
    throw new Error(
      `Run ${options.runId} already exists in hot storage; refusing to overwrite it.`,
    );
  }
  const payload = JSON.parse(
    String(await gunzipAsync(await readFile(payloadPath))),
  ) as ArchivePayload;
  const files = payload.files.map((file) => {
    const target = join(runDir, file.path);
    const relativePath = relative(runDir, target);
    if (!relativePath || relativePath.startsWith("..")) {
      throw new Error(`Archive for ${options.runId} contains an invalid path.`);
    }
    return { relativePath, content: Buffer.from(file.contentBase64, "base64") };
  });
  const stagingRoot = join(options.runsRoot, RUNS_ROOT_STAGING_DIR_NAME);
  await mkdir(stagingRoot, { recursive: true });
  const stagingDir = await mkdtemp(join(stagingRoot, "restore-"));
  try {
    for (const file of files) {
      const target = join(stagingDir, file.relativePath);
      await mkdir(dirname(target), { recursive: true });
      if (options.writeRestoreFile === undefined) {
        await writeFile(target, file.content);
      } else {
        await options.writeRestoreFile(target, file.content);
      }
    }
    await rename(stagingDir, runDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await rmdir(stagingRoot).catch(() => undefined);
    throw error;
  }
  await rmdir(stagingRoot).catch(() => undefined);
  await rm(payloadPath, { force: true });
  await rm(manifestPath, { force: true });
}

export async function readArchiveManifest(
  runsRoot: string,
  runId: string,
): Promise<ArchiveManifestReadResult> {
  const entry = archiveManifestEntryName(runId);
  let text: string;
  try {
    text = await readFile(archiveManifestPath(runsRoot, runId), "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return {};
    }
    return {
      problem: {
        entry,
        code: "unreadable",
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      },
    };
  }
  return parseArchiveManifest(entry, runId, text);
}

export async function readArchiveManifests(runsRoot: string): Promise<ArchiveManifestScan> {
  let entries: Dirent[];
  try {
    entries = await readdir(storageArchiveDir(runsRoot), { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { manifests: [], problems: [] };
    }
    return {
      manifests: [],
      problems: [
        {
          entry: storageArchiveDir(runsRoot),
          code: "unreadable",
          message: `archive directory could not be read: ${errorMessage(error)}`,
        },
      ],
    };
  }
  const manifests: ArchiveManifest[] = [];
  const problems: ArchiveManifestProblem[] = [];
  const manifestEntries = entries
    .filter((entry) => entry.isFile() && isArchiveManifestEntry(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of manifestEntries) {
    const runId = archiveManifestRunIdFromEntry(entry.name);
    if (runId === undefined) {
      continue;
    }
    let text: string;
    try {
      text = await readFile(archiveManifestPath(runsRoot, runId), "utf8");
    } catch (error) {
      problems.push({
        entry: entry.name,
        code: "unreadable",
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      });
      continue;
    }
    const parsed = parseArchiveManifest(entry.name, runId, text);
    if (parsed.problem !== undefined) {
      problems.push(parsed.problem);
    } else if (parsed.manifest !== undefined) {
      manifests.push(parsed.manifest);
    }
  }
  return { manifests, problems };
}

async function readDirectoryPayload(root: string): Promise<ArchivePayload["files"]> {
  const files: { path: string; contentBase64: string }[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile()) {
        files.push({
          path: normalizeArchivePath(relative(root, entryPath)),
          contentBase64: await streamFileBase64(entryPath),
        });
      }
    }
  }
  await visit(root);
  return files;
}

function normalizeArchivePath(path: string): string {
  return path.replace(/\\/g, "/");
}

async function streamFileBase64(path: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(path)) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("base64");
}

function archiveIneligibilityError(
  runId: string,
  assessment: StorageEligibilityAssessment,
  qualifier: "not" | "no longer",
): Error {
  if (assessment.code === "lock-live") {
    return new Error(`Run ${runId} is held by a live process and cannot be archived.`);
  }
  if (assessment.code === "pinned") {
    return new Error(`Run ${runId} is pinned and cannot be archived.`);
  }
  return new Error(
    `Run ${runId} is ${qualifier} storage-eligible and cannot be archived: ${assessment.message}`,
  );
}
