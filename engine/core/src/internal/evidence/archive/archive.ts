import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";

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
import { isNodeError } from "../../../json/json.js";
import {
  type ArchiveManifest,
  type ArchiveManifestProblem,
  archiveManifestEntryName,
  archiveManifestPath,
  archiveManifestRunIdFromEntry,
  isArchiveManifestEntry,
  parseArchiveManifest,
  storageArchiveDir,
} from "../../run-store/artifacts/artifacts.js";
import { readBoundedTextFile } from "../../run-store/events/events.js";
import type { RunStateClassification } from "../../run-store/summaries/summaries.js";
import { boundedDiagnostics, RUN_ID_PATTERN } from "../projection/projection.js";

export interface ArchiveManifestRecord {
  readonly runId: string;
  readonly present: boolean;
  readonly manifest?: Pick<ArchiveManifest, "status" | "workflowId" | "lastTimestamp">;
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
  const archiveDir = storageArchiveDir(runsRoot);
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
    if (entry.isFile() === false || isArchiveManifestEntry(entry.name) === false) {
      continue;
    }
    const runId = archiveManifestRunIdFromEntry(entry.name);
    if (runId === undefined || RUN_ID_PATTERN.test(runId) === false) {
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

  const read = await readBoundedTextFile(archiveManifestPath(runsRoot, runId), {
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

  const parsed = parseArchiveManifest(archiveManifestEntryName(runId), runId, read.text);
  if (parsed.manifest === undefined) {
    return {
      runId,
      present: true,
      diagnostics: [
        {
          code: "malformed-record",
          message:
            parsed.problem === undefined
              ? "The archive manifest is not an object."
              : manifestProblemMessage(parsed.problem),
        },
      ],
      bytesRead: read.bytesRead,
    };
  }

  const manifest = parsed.manifest;
  return {
    runId: manifest.runId,
    present: true,
    manifest: {
      ...(manifest.status === undefined ? {} : { status: manifest.status }),
      ...(manifest.workflowId === undefined ? {} : { workflowId: manifest.workflowId }),
      ...(manifest.lastTimestamp === undefined ? {} : { lastTimestamp: manifest.lastTimestamp }),
    },
    diagnostics:
      parsed.problem?.code === "run-id-mismatch"
        ? [
            {
              code: "changed-source",
              message: "The archive manifest run id does not match its file name.",
            },
          ]
        : [],
    bytesRead: read.bytesRead,
  };
}

function manifestProblemMessage(problem: ArchiveManifestProblem): string {
  switch (problem.code) {
    case "invalid-json":
      return "The archive manifest is not valid JSON.";
    case "not-object":
      return "The archive manifest is not an object.";
    case "invalid-run-id":
      return "The archive manifest run id is invalid.";
    case "invalid-payload-format":
      return "The archive manifest payload format is unsupported.";
    case "unsupported-schema-version":
      return "The archive manifest has an unsupported schemaVersion.";
    case "run-id-mismatch":
      return "The archive manifest run id does not match its file name.";
    default:
      return `The archive manifest is invalid: ${problem.message}`;
  }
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
