import { createReadStream, type Dirent } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { isNodeError } from "../../../json/json.js";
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
  await writeFile(
    archivePayloadPath(options.runsRoot, options.runId),
    await gzipAsync(JSON.stringify(payload)),
    "utf8",
  );
  await writeFile(
    archiveManifestPath(options.runsRoot, options.runId),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  await rm(runDir, { recursive: true, force: true });
}

/**
 * Restores an archived run's historical files without creating a new run
 * track. This is an intentional exception to the creation invariant that a
 * new run directory always owns a track: a restored run is historical, so a
 * legacy archive without `track.json` must stay classifiable as unknown
 * instead of being given a synthetic current track.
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
): Promise<ArchiveManifest | undefined> {
  try {
    return JSON.parse(
      await readFile(archiveManifestPath(runsRoot, runId), "utf8"),
    ) as ArchiveManifest;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

export async function readArchiveManifests(runsRoot: string): Promise<ArchiveManifest[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(storageArchiveDir(runsRoot), { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const manifests: ArchiveManifest[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".manifest.json")) {
      continue;
    }
    manifests.push(
      JSON.parse(
        await readFile(join(storageArchiveDir(runsRoot), entry.name), "utf8"),
      ) as ArchiveManifest,
    );
  }
  return manifests;
}

export async function listArchivedRunIds(runsRoot: string): Promise<string[]> {
  return (await readArchiveManifests(runsRoot)).map((manifest) => manifest.runId).sort();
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
