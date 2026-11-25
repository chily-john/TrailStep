import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import type {
  EvidenceCoverage,
  EvidenceDiagnostic,
  EvidenceQueryLimits,
  ListRunEvidenceOptions,
  RunEvidence,
  RunEvidenceListResult,
} from "../../../contracts/evidence/evidence.js";
import { isNodeError } from "../../../json/json.js";
import { isReservedRunsRootEntry } from "../../../internal/run-store/artifacts/artifacts.js";
import { listArchivedManifests } from "../archive/archive.js";
import { inspectArchivedRecord, inspectHotRun } from "../inspect/inspect.js";
import {
  boundedDiagnostics,
  pushDiagnostic,
  resolveEvidenceQueryLimits,
  resolveQueryRunsRoot,
  unknownEvidence,
} from "../projection/projection.js";

/** List run evidence envelopes, newest first, under a bounded scan budget. */
export async function listRunEvidence(
  options: ListRunEvidenceOptions,
): Promise<RunEvidenceListResult> {
  const runsRoot = resolveQueryRunsRoot(options);
  const limits = resolveEvidenceQueryLimits(options.limits);
  const now = options.now ?? (() => new Date());
  const observedAt = now().toISOString();
  const deadline = Date.now() + limits.deadlineMs;
  const diagnostics: EvidenceDiagnostic[] = [];

  const entries: { readonly evidence: RunEvidence; readonly lastTimestamp?: string }[] = [];
  let scannedRuns = 0;
  let archivedRuns = 0;
  let bytesRead = 0;
  let truncated = false;

  let hotEntries: Dirent[];
  try {
    hotEntries = await readdir(runsRoot, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      hotEntries = [];
    } else {
      return {
        entries: [],
        coverage: "unknown",
        diagnostics: [{ code: "unreadable-source", message: "The runs root could not be read." }],
        scannedRuns: 0,
        archivedRuns: 0,
        bytesRead: 0,
        truncated: false,
      };
    }
  }

  for (const entry of hotEntries) {
    if (entry.isDirectory() === false || isReservedRunsRootEntry(entry.name)) {
      continue;
    }
    if (scanBudgetHit({ scannedRuns, limits, deadline, signal: options.signal })) {
      truncated = true;
      pushDiagnostic(diagnostics, {
        code: "budget-exceeded",
        message: "The run listing budget was exceeded before every hot run was examined.",
      });
      break;
    }
    scannedRuns += 1;

    const runId = entry.name;
    try {
      const inspected = await inspectHotRun({
        runDir: join(runsRoot, runId),
        runId,
        project: options.project,
        limits,
        observedAt,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      bytesRead += inspected.scan.bytesRead;
      for (const diagnostic of inspected.scan.diagnostics) {
        if (diagnostic.code === "budget-exceeded") {
          pushDiagnostic(diagnostics, diagnostic);
        }
      }
      if (matchesListFilters(inspected, options)) {
        entries.push({
          evidence: inspected.evidence,
          ...(inspected.lastTimestamp === undefined
            ? {}
            : { lastTimestamp: inspected.lastTimestamp }),
        });
      }
    } catch {
      entries.push({
        evidence: unknownEvidence({
          project: options.project,
          runId,
          storage: "unreadable",
          observedAt,
          diagnostics: [
            {
              code: "unreadable-source",
              message: "The hot run could not be inspected within the query budget.",
            },
          ],
        }),
      });
    }
  }

  if (options.includeArchived !== false) {
    const archived = await listArchivedManifests(runsRoot, limits, {
      remainingRuns: Math.max(0, limits.maxRuns - scannedRuns),
      deadline,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    diagnostics.push(...archived.diagnostics);
    bytesRead += archived.bytesRead;
    if (archived.truncated) {
      truncated = true;
    }
    for (const record of archived.records) {
      if (options.signal?.aborted === true || Date.now() >= deadline) {
        truncated = true;
        pushDiagnostic(diagnostics, {
          code: "budget-exceeded",
          message: "The run listing budget was exceeded before every archived run was examined.",
        });
        break;
      }
      archivedRuns += 1;

      const archivedEntry = await inspectArchivedRecord({
        runsRoot,
        record,
        project: options.project,
        limits,
        observedAt,
        observedAtForManifest: observedAt,
        ...(options.archive === undefined ? {} : { archive: options.archive }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (matchesListFilters(archivedEntry, options)) {
        entries.push({
          evidence: archivedEntry.evidence,
          ...(archivedEntry.lastTimestamp === undefined
            ? {}
            : { lastTimestamp: archivedEntry.lastTimestamp }),
        });
      }
    }
    scannedRuns += archived.examined;
  }

  entries.sort(compareListEntries);

  const limit = Math.max(0, Math.floor(options.limit ?? limits.maxRuns));
  let limited = entries;
  if (entries.length > limit) {
    limited = entries.slice(0, limit);
    truncated = true;
    pushDiagnostic(diagnostics, {
      code: "budget-exceeded",
      message: "The result entry limit was reached; more runs matched the query.",
    });
  }

  const coverage: EvidenceCoverage = truncated
    ? "partial"
    : limited.some((entry) => entry.evidence.execution.coverage !== "complete")
      ? "partial"
      : "complete";

  return {
    entries: limited.map((entry) => entry.evidence),
    coverage,
    diagnostics: boundedDiagnostics(diagnostics),
    scannedRuns,
    archivedRuns,
    bytesRead,
    truncated,
  };
}

function matchesListFilters(
  entry: {
    readonly evidence: RunEvidence;
    readonly lastTimestamp?: string;
  },
  options: ListRunEvidenceOptions,
): boolean {
  if (
    options.state !== undefined &&
    options.state.includes(entry.evidence.execution.state) === false
  ) {
    return false;
  }
  if (options.workflowId !== undefined && entry.evidence.run.workflowId !== options.workflowId) {
    return false;
  }
  return timestampInRange(entry.lastTimestamp, options.since, options.until);
}

function timestampInRange(
  timestamp: string | undefined,
  since: string | undefined,
  until: string | undefined,
): boolean {
  if (since === undefined && until === undefined) {
    return true;
  }
  if (timestamp === undefined) {
    return false;
  }
  const value = Date.parse(timestamp);
  if (Number.isFinite(value) === false) {
    return false;
  }
  if (since !== undefined) {
    const sinceValue = Date.parse(since);
    if (Number.isFinite(sinceValue) === false || value < sinceValue) {
      return false;
    }
  }
  if (until !== undefined) {
    const untilValue = Date.parse(until);
    if (Number.isFinite(untilValue) === false || value > untilValue) {
      return false;
    }
  }
  return true;
}

function compareListEntries(
  left: { readonly evidence: RunEvidence; readonly lastTimestamp?: string },
  right: { readonly evidence: RunEvidence; readonly lastTimestamp?: string },
): number {
  return (
    compareTimestampDescending(left.lastTimestamp, right.lastTimestamp) ||
    left.evidence.run.runId.localeCompare(right.evidence.run.runId)
  );
}

function compareTimestampDescending(left: string | undefined, right: string | undefined): number {
  const leftTime = left === undefined ? Number.NEGATIVE_INFINITY : Date.parse(left);
  const rightTime = right === undefined ? Number.NEGATIVE_INFINITY : Date.parse(right);
  return (
    (Number.isFinite(rightTime) ? rightTime : Number.NEGATIVE_INFINITY) -
    (Number.isFinite(leftTime) ? leftTime : Number.NEGATIVE_INFINITY)
  );
}

function scanBudgetHit(options: {
  readonly scannedRuns: number;
  readonly limits: EvidenceQueryLimits;
  readonly deadline: number;
  readonly signal?: AbortSignal;
}): boolean {
  return (
    options.scannedRuns >= options.limits.maxRuns ||
    options.signal?.aborted === true ||
    Date.now() >= options.deadline
  );
}
