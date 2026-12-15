import { randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { errorMessage, isNodeError, isPlainObject } from "../../../json/json.js";
import { assessStorageEligibility, type StorageEligibilityAssessment } from "./eligibility.js";
import {
  archiveManifestPath,
  archivePayloadPath,
  pathExists,
  storageArchiveDir,
  validateStorageRunId,
} from "./paths.js";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface ArchiveManifest {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly archivedAt: string;
  readonly sourceRunDir: string;
  readonly workflowId?: string;
  readonly lastTimestamp?: string;
  readonly status?: string;
  readonly pinned?: boolean;
}

interface ArchivePayload {
  readonly manifest: ArchiveManifest;
  readonly files: readonly { readonly path: string; readonly contentBase64: string }[];
}

/** One archive manifest entry that could not be read or decoded. */
export interface ArchiveManifestProblem {
  readonly entry: string;
  readonly message: string;
}

/** Result of reading one named archive manifest without throwing on corruption. */
export interface ArchiveManifestReadResult {
  readonly manifest?: ArchiveManifest;
  readonly problem?: ArchiveManifestProblem;
}

/** Result of scanning the archive directory: valid manifests plus per-entry problems. */
export interface ArchiveManifestScan {
  readonly manifests: readonly ArchiveManifest[];
  readonly problems: readonly ArchiveManifestProblem[];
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
    schemaVersion: 1,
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
  await mkdir(runDir, { recursive: true });
  for (const file of payload.files) {
    const target = join(runDir, file.path);
    if (!relative(runDir, target) || relative(runDir, target).startsWith("..")) {
      throw new Error(`Archive for ${options.runId} contains an invalid path.`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(file.contentBase64, "base64"));
  }
  await rm(payloadPath, { force: true });
  await rm(manifestPath, { force: true });
}

export async function readArchiveManifest(
  runsRoot: string,
  runId: string,
): Promise<ArchiveManifestReadResult> {
  const entry = `${runId}.manifest.json`;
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
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      },
    };
  }
  return parseArchiveManifest(entry, text);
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
          message: `archive directory could not be read: ${errorMessage(error)}`,
        },
      ],
    };
  }
  const manifests: ArchiveManifest[] = [];
  const problems: ArchiveManifestProblem[] = [];
  const manifestEntries = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".manifest.json"))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of manifestEntries) {
    let text: string;
    try {
      text = await readFile(join(storageArchiveDir(runsRoot), entry.name), "utf8");
    } catch (error) {
      problems.push({
        entry: entry.name,
        message: `archive manifest could not be read: ${errorMessage(error)}`,
      });
      continue;
    }
    const parsed = parseArchiveManifest(entry.name, text);
    if (parsed.problem !== undefined) {
      problems.push(parsed.problem);
    } else if (parsed.manifest !== undefined) {
      manifests.push(parsed.manifest);
    }
  }
  return { manifests, problems };
}

function parseArchiveManifest(entry: string, text: string): ArchiveManifestReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      problem: { entry, message: `archive manifest is not valid JSON: ${errorMessage(error)}` },
    };
  }
  if (!isPlainObject(parsed)) {
    return { problem: { entry, message: "archive manifest is not a JSON object." } };
  }
  if (parsed.schemaVersion !== 1) {
    return { problem: { entry, message: "archive manifest has an unsupported schemaVersion." } };
  }
  if (typeof parsed.runId !== "string" || parsed.runId.length === 0) {
    return { problem: { entry, message: "archive manifest runId must be a non-empty string." } };
  }
  if (typeof parsed.archivedAt !== "string") {
    return { problem: { entry, message: "archive manifest archivedAt must be a string." } };
  }
  if (typeof parsed.sourceRunDir !== "string") {
    return { problem: { entry, message: "archive manifest sourceRunDir must be a string." } };
  }
  if (parsed.workflowId !== undefined && typeof parsed.workflowId !== "string") {
    return { problem: { entry, message: "archive manifest workflowId must be a string." } };
  }
  if (parsed.lastTimestamp !== undefined && typeof parsed.lastTimestamp !== "string") {
    return { problem: { entry, message: "archive manifest lastTimestamp must be a string." } };
  }
  if (parsed.status !== undefined && typeof parsed.status !== "string") {
    return { problem: { entry, message: "archive manifest status must be a string." } };
  }
  if (parsed.pinned !== undefined && typeof parsed.pinned !== "boolean") {
    return { problem: { entry, message: "archive manifest pinned must be a boolean." } };
  }
  return {
    manifest: {
      schemaVersion: 1,
      runId: parsed.runId,
      archivedAt: parsed.archivedAt,
      sourceRunDir: parsed.sourceRunDir,
      ...(parsed.workflowId === undefined ? {} : { workflowId: parsed.workflowId }),
      ...(parsed.lastTimestamp === undefined ? {} : { lastTimestamp: parsed.lastTimestamp }),
      ...(parsed.status === undefined ? {} : { status: parsed.status }),
      ...(parsed.pinned === undefined ? {} : { pinned: parsed.pinned }),
    },
  };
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
