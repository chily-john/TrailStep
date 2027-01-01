import { stat } from "node:fs/promises";
import { join, sep } from "node:path";

import {
  RUNS_ARCHIVE_DIR_NAME,
  TRAILSTEP_DIR_NAME,
  trailstepRunsRootPath,
} from "../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError, isPlainObject } from "../../../json/json.js";
import { RUN_ID_PATTERN, validateRunIdentifier } from "../run-identifier.js";

export { RUNS_ARCHIVE_DIR_NAME, TRAILSTEP_DIR_NAME };

/**
 * How old a staging directory must be before a later run creation removes it.
 * A live creation writes its track and renames within milliseconds, so one day
 * is unambiguously stale and can never race a healthy creator.
 */
export const STALE_RUN_STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Archive payload format recorded in the manifest and used for the payload path. */
export const ARCHIVE_PAYLOAD_FORMAT = "tar.gz" as const;

/** Archive payload suffix; a payload is a standard gzip-compressed tar archive. */
const ARCHIVE_PAYLOAD_SUFFIX = `.${ARCHIVE_PAYLOAD_FORMAT}`;

/** Archive manifest suffix; one manifest file per archived run. */
const ARCHIVE_MANIFEST_SUFFIX = ".manifest.json";

/** The one archive manifest schema version this reader accepts (D4). */
export const ARCHIVE_MANIFEST_SCHEMA_VERSION = 2 as const;

/**
 * The durable archive manifest written by `archiveRun`.
 *
 * D4 tolerance policy (single parser for lifecycle, evidence and summaries):
 * - the JSON must decode to an object with exactly schemaVersion 2 and a
 *   pattern-valid non-empty `runId` that matches the manifest file name, and
 *   must record `payloadFormat: "tar.gz"`;
 * - schemaVersion 1 manifests (the removed legacy JSON/base64 payload format)
 *   are reported as `unsupported-schema-version` and are never restorable;
 * - `archivedAt`/`sourceRunDir` and the metadata fields are optional on read
 *   (read-only projections tolerate minimal manifests) but when present they
 *   must have the declared primitive type;
 * - unknown extra fields are ignored; malformed syntax/types, unsupported
 *   versions and a runId/file-name mismatch are reported as a problem, never
 *   guessed. Consumers keep their own diagnostic text and byte/time budgets.
 */

export interface ArchiveManifest {
  readonly schemaVersion: typeof ARCHIVE_MANIFEST_SCHEMA_VERSION;
  readonly payloadFormat: typeof ARCHIVE_PAYLOAD_FORMAT;
  readonly runId: string;
  readonly archivedAt?: string;
  readonly sourceRunDir?: string;
  readonly workflowId?: string;
  readonly lastTimestamp?: string;
  readonly status?: string;
  readonly pinned?: boolean;
}

export type ArchiveManifestProblemCode =
  | "invalid-json"
  | "unreadable"
  | "not-object"
  | "unsupported-schema-version"
  | "invalid-payload-format"
  | "invalid-run-id"
  | "run-id-mismatch"
  | "invalid-archived-at"
  | "invalid-source-run-dir"
  | "invalid-workflow-id"
  | "invalid-last-timestamp"
  | "invalid-status"
  | "invalid-pinned";

/** One archive manifest entry that could not be read or decoded. */
export interface ArchiveManifestProblem {
  readonly entry: string;
  readonly code: ArchiveManifestProblemCode;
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

export function defaultRunsRoot(cwd: string): string {
  return trailstepRunsRootPath(cwd);
}

export function runStatePath(runDir: string): string {
  return join(runDir, "state.json");
}

export function globalStatePath(runDir: string): string {
  return join(runDir, "global-state.json");
}

export function branchStatesDirPath(runDir: string): string {
  return join(runDir, "branches");
}

export function branchStatePath(runDir: string, branchId: string): string {
  return join(branchStatesDirPath(runDir), `${branchId}.state.json`);
}

export function storageArchiveDir(runsRoot: string): string {
  return join(runsRoot, RUNS_ARCHIVE_DIR_NAME);
}

export function isStorageArchivePath(runsRoot: string, runDir: string): boolean {
  const archiveDir = storageArchiveDir(runsRoot);
  return runDir === archiveDir || runDir.startsWith(`${archiveDir}${sep}`);
}

export function storagePinPath(runDir: string): string {
  return join(runDir, ".trailstep-pin.json");
}

export async function validateStorageRunId(runsRoot: string, runId: string): Promise<string> {
  const validated = await validateRunIdentifier(runId, {
    cwd: process.cwd(),
    runsRoot,
    access: "mutate",
    form: "name",
  });
  return validated.runDir;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function archivePayloadPath(runsRoot: string, runId: string): string {
  return join(storageArchiveDir(runsRoot), `${runId}${ARCHIVE_PAYLOAD_SUFFIX}`);
}

export function archiveManifestEntryName(runId: string): string {
  return `${runId}${ARCHIVE_MANIFEST_SUFFIX}`;
}

export function archiveManifestPath(runsRoot: string, runId: string): string {
  return join(storageArchiveDir(runsRoot), archiveManifestEntryName(runId));
}

export function isArchiveManifestEntry(entryName: string): boolean {
  return entryName.endsWith(ARCHIVE_MANIFEST_SUFFIX);
}

export function archiveManifestRunIdFromEntry(entryName: string): string | undefined {
  if (!isArchiveManifestEntry(entryName)) {
    return undefined;
  }
  const runId = entryName.slice(0, -ARCHIVE_MANIFEST_SUFFIX.length);
  return runId.length === 0 ? undefined : runId;
}

/**
 * The one archive-manifest parser (D4). `entry` is the manifest file name used
 * in problem diagnostics and `expectedRunId` is the run id derived from it.
 */
export function parseArchiveManifest(
  entry: string,
  expectedRunId: string,
  text: string,
): ArchiveManifestReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      problem: {
        entry,
        code: "invalid-json",
        message: `archive manifest is not valid JSON: ${errorMessage(error)}`,
      },
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      problem: {
        entry,
        code: "not-object",
        message: "archive manifest is not a JSON object.",
      },
    };
  }
  if (parsed.schemaVersion !== ARCHIVE_MANIFEST_SCHEMA_VERSION) {
    return {
      problem: {
        entry,
        code: "unsupported-schema-version",
        message: "archive manifest has an unsupported schemaVersion.",
      },
    };
  }
  if (parsed.payloadFormat !== ARCHIVE_PAYLOAD_FORMAT) {
    return {
      problem: {
        entry,
        code: "invalid-payload-format",
        message: 'archive manifest payloadFormat must be "tar.gz".',
      },
    };
  }
  if (typeof parsed.runId !== "string" || parsed.runId.length === 0) {
    return {
      problem: {
        entry,
        code: "invalid-run-id",
        message: "archive manifest runId must be a non-empty string.",
      },
    };
  }
  if (RUN_ID_PATTERN.test(parsed.runId) === false) {
    return {
      problem: {
        entry,
        code: "invalid-run-id",
        message: "archive manifest runId is not a valid run id.",
      },
    };
  }
  if (parsed.archivedAt !== undefined && typeof parsed.archivedAt !== "string") {
    return {
      problem: {
        entry,
        code: "invalid-archived-at",
        message: "archive manifest archivedAt must be a string.",
      },
    };
  }
  if (parsed.sourceRunDir !== undefined && typeof parsed.sourceRunDir !== "string") {
    return {
      problem: {
        entry,
        code: "invalid-source-run-dir",
        message: "archive manifest sourceRunDir must be a string.",
      },
    };
  }
  if (parsed.workflowId !== undefined && typeof parsed.workflowId !== "string") {
    return {
      problem: {
        entry,
        code: "invalid-workflow-id",
        message: "archive manifest workflowId must be a string.",
      },
    };
  }
  if (parsed.lastTimestamp !== undefined && typeof parsed.lastTimestamp !== "string") {
    return {
      problem: {
        entry,
        code: "invalid-last-timestamp",
        message: "archive manifest lastTimestamp must be a string.",
      },
    };
  }
  if (parsed.status !== undefined && typeof parsed.status !== "string") {
    return {
      problem: {
        entry,
        code: "invalid-status",
        message: "archive manifest status must be a string.",
      },
    };
  }
  if (parsed.pinned !== undefined && typeof parsed.pinned !== "boolean") {
    return {
      problem: {
        entry,
        code: "invalid-pinned",
        message: "archive manifest pinned must be a boolean.",
      },
    };
  }
  const manifest: ArchiveManifest = {
    schemaVersion: ARCHIVE_MANIFEST_SCHEMA_VERSION,
    payloadFormat: ARCHIVE_PAYLOAD_FORMAT,
    runId: parsed.runId,
    ...(parsed.archivedAt === undefined ? {} : { archivedAt: parsed.archivedAt }),
    ...(parsed.sourceRunDir === undefined ? {} : { sourceRunDir: parsed.sourceRunDir }),
    ...(parsed.workflowId === undefined ? {} : { workflowId: parsed.workflowId }),
    ...(parsed.lastTimestamp === undefined ? {} : { lastTimestamp: parsed.lastTimestamp }),
    ...(parsed.status === undefined ? {} : { status: parsed.status }),
    ...(parsed.pinned === undefined ? {} : { pinned: parsed.pinned }),
  };
  if (manifest.runId !== expectedRunId) {
    return {
      manifest,
      problem: {
        entry,
        code: "run-id-mismatch",
        message: "archive manifest run id does not match its file name.",
      },
    };
  }
  return { manifest };
}
