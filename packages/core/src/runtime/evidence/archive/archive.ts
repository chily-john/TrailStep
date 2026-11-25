import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  type EvidenceDiagnostic,
  type EvidenceExecutionState,
  type EvidenceProjectIdentity,
  type EvidenceQueryLimits,
  RUN_EVIDENCE_KIND,
  RUN_EVIDENCE_QUERY_PROJECTOR_REVISION,
  RUN_EVIDENCE_SCHEMA_VERSION,
  type RunEvidence,
  type RunEvidenceRunRef,
} from "../../../contracts/evidence/evidence.js";
import { isNodeError, isPlainObject } from "../../../json/json.js";
import { readBoundedTextFile } from "../../../internal/run-store/events/events.js";
import type { RunStateClassification } from "../../../internal/run-store/summaries/summaries.js";
import { boundedDiagnostics, RUN_ID_PATTERN } from "../projection/projection.js";

const ARCHIVE_DIR = ".archive";

export interface ArchiveManifestRecord {
  readonly runId: string;
  readonly present: boolean;
  readonly manifest?: {
    readonly status?: string;
    readonly workflowId?: string;
    readonly lastTimestamp?: string;
  };
  readonly diagnostics: readonly EvidenceDiagnostic[];
  readonly bytesRead: number;
}

export interface ArchiveManifestListing {
  readonly records: readonly ArchiveManifestRecord[];
  readonly diagnostics: readonly EvidenceDiagnostic[];
  readonly bytesRead: number;
  /** Manifests the discovery loop attempted to read, including malformed ones. */
  readonly examined: number;
  /** True when a run/byte/deadline/abort budget stopped discovery early. */
  readonly truncated: boolean;
}

export function manifestEvidence(
  record: ArchiveManifestRecord,
  options: {
    readonly project: EvidenceProjectIdentity;
    readonly observedAt: string;
    readonly extraDiagnostics: readonly EvidenceDiagnostic[];
  },
): {
  readonly evidence: RunEvidence;
  readonly classification?: RunStateClassification;
  readonly lastTimestamp?: string;
} {
  const status = record.manifest?.status;
  const state: EvidenceExecutionState =
    status === "completed" || status === "failed" || status === "cancelled" ? status : "unknown";
  const diagnostics = boundedDiagnostics([
    ...record.diagnostics,
    ...options.extraDiagnostics,
    {
      code: "partial-coverage",
      message: "Archived evidence is limited to the manifest until archive reads are implemented.",
    },
  ]);
  const run: RunEvidenceRunRef = {
    project: options.project,
    runId: record.runId,
    identityQuality: "unknown",
    ...(record.manifest?.workflowId === undefined
      ? {}
      : { workflowId: record.manifest.workflowId }),
  };
  return {
    evidence: {
      kind: RUN_EVIDENCE_KIND,
      schemaVersion: RUN_EVIDENCE_SCHEMA_VERSION,
      observedAt: options.observedAt,
      projectorRevision: RUN_EVIDENCE_QUERY_PROJECTOR_REVISION,
      run,
      execution: {
        state,
        storage: "archived",
        coverage: "unknown",
        diagnostics,
      },
    },
    ...(record.manifest?.lastTimestamp === undefined
      ? {}
      : { lastTimestamp: record.manifest.lastTimestamp }),
  };
}

export async function listArchivedManifests(
  runsRoot: string,
  limits: EvidenceQueryLimits,
  options: {
    readonly remainingRuns: number;
    readonly deadline: number;
    readonly signal?: AbortSignal;
  },
): Promise<ArchiveManifestListing> {
  const archiveDir = join(runsRoot, ARCHIVE_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(archiveDir, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { records: [], diagnostics: [], bytesRead: 0, examined: 0, truncated: false };
    }
    return {
      records: [],
      diagnostics: [
        { code: "unreadable-source", message: "The archive directory could not be read." },
      ],
      bytesRead: 0,
      examined: 0,
      truncated: false,
    };
  }

  const records: ArchiveManifestRecord[] = [];
  const diagnostics: EvidenceDiagnostic[] = [];
  let bytesRead = 0;
  let examined = 0;
  let truncated = false;
  // Each manifest read is separately capped at maxTrackBytes. The pass as a
  // whole is capped by the remaining run allowance, so a small maxRuns cannot
  // still read every manifest first and apply the budget afterwards.
  const byteBudget = options.remainingRuns * limits.maxTrackBytes;

  for (const entry of entries) {
    if (entry.isFile() === false || entry.name.endsWith(".manifest.json") === false) {
      continue;
    }
    const runId = entry.name.slice(0, -".manifest.json".length);
    if (RUN_ID_PATTERN.test(runId) === false) {
      continue;
    }

    const stopReason = archiveDiscoveryStopReason({
      examined,
      remainingRuns: options.remainingRuns,
      bytesRead,
      byteBudget,
      deadline: options.deadline,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (stopReason !== undefined) {
      truncated = true;
      diagnostics.push({
        code: "budget-exceeded",
        message: `Archive manifest discovery stopped: ${stopReason}.`,
      });
      break;
    }

    examined += 1;
    const record = await readArchiveManifest(runsRoot, runId, limits, options.signal);
    bytesRead += record.bytesRead;
    if (record.present) {
      records.push(record);
    }
    if (options.signal?.aborted === true) {
      truncated = true;
      diagnostics.push({
        code: "budget-exceeded",
        message: "Archive manifest discovery stopped: the query was aborted.",
      });
      break;
    }
  }

  return { records, diagnostics, bytesRead, examined, truncated };
}

export async function readArchiveManifest(
  runsRoot: string,
  runId: string,
  limits: EvidenceQueryLimits,
  signal?: AbortSignal,
): Promise<ArchiveManifestRecord> {
  if (RUN_ID_PATTERN.test(runId) === false) {
    return {
      runId,
      present: false,
      diagnostics: [{ code: "malformed-record", message: "The archive run id is invalid." }],
      bytesRead: 0,
    };
  }

  const read = await readBoundedTextFile(join(runsRoot, ARCHIVE_DIR, `${runId}.manifest.json`), {
    maxBytes: limits.maxTrackBytes,
    ...(signal === undefined ? {} : { signal }),
  });
  if (read.status === "missing") {
    return { runId, present: false, diagnostics: [], bytesRead: read.bytesRead };
  }
  if (read.status !== "ok" || read.aborted || read.truncated) {
    return {
      runId,
      present: true,
      diagnostics: [
        {
          code: read.aborted ? "budget-exceeded" : "unreadable-source",
          message: "The archive manifest could not be read within the metadata budget.",
        },
      ],
      bytesRead: read.bytesRead,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    return {
      runId,
      present: true,
      diagnostics: [
        { code: "malformed-record", message: "The archive manifest is not valid JSON." },
      ],
      bytesRead: read.bytesRead,
    };
  }
  if (isPlainObject(parsed) === false) {
    return {
      runId,
      present: true,
      diagnostics: [
        { code: "malformed-record", message: "The archive manifest is not an object." },
      ],
      bytesRead: read.bytesRead,
    };
  }

  const manifestRunId = typeof parsed.runId === "string" ? parsed.runId : runId;
  if (RUN_ID_PATTERN.test(manifestRunId) === false) {
    return {
      runId,
      present: true,
      diagnostics: [
        { code: "malformed-record", message: "The archive manifest run id is invalid." },
      ],
      bytesRead: read.bytesRead,
    };
  }

  return {
    runId: manifestRunId,
    present: true,
    manifest: {
      ...(typeof parsed.status === "string" ? { status: parsed.status } : {}),
      ...(typeof parsed.workflowId === "string" ? { workflowId: parsed.workflowId } : {}),
      ...(typeof parsed.lastTimestamp === "string" ? { lastTimestamp: parsed.lastTimestamp } : {}),
    },
    diagnostics:
      manifestRunId === runId
        ? []
        : [
            {
              code: "changed-source",
              message: "The archive manifest run id does not match its file name.",
            },
          ],
    bytesRead: read.bytesRead,
  };
}

function archiveDiscoveryStopReason(options: {
  readonly examined: number;
  readonly remainingRuns: number;
  readonly bytesRead: number;
  readonly byteBudget: number;
  readonly deadline: number;
  readonly signal?: AbortSignal;
}): string | undefined {
  if (options.signal?.aborted === true) {
    return "the query was aborted";
  }
  if (options.examined >= options.remainingRuns) {
    return "the maxRuns budget was reached";
  }
  if (options.bytesRead >= options.byteBudget) {
    return "the archive manifest byte budget was reached";
  }
  if (Date.now() >= options.deadline) {
    return "the query deadline was exceeded";
  }
  return undefined;
}
