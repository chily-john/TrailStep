import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  DEFAULT_EVIDENCE_QUERY_LIMITS,
  type EvidenceDiagnostic,
  type EvidenceQueryContext,
  type EvidenceQueryLimits,
  type EvidenceSourceRef,
  isSafeEvidenceArtifactPath,
} from "../../../contracts/evidence/evidence.js";
import { isNodeError } from "../../../json/json.js";
import { defaultRunsRoot } from "../../run-store/artifacts/artifacts.js";
import { RUN_ID_PATTERN } from "../../run-store/run-store.js";

const MAX_DIAGNOSTICS = 16;

export { RUN_ID_PATTERN };

const EVENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function boundedDiagnostics(
  diagnostics: readonly EvidenceDiagnostic[],
): readonly EvidenceDiagnostic[] {
  const seen = new Set<string>();
  const result: EvidenceDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.code}\u0000${diagnostic.message ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(diagnostic);
    if (result.length === MAX_DIAGNOSTICS) {
      break;
    }
  }
  return result;
}

export function mergeDiagnostics(
  ...groups: readonly (readonly EvidenceDiagnostic[])[]
): readonly EvidenceDiagnostic[] {
  return boundedDiagnostics(groups.flat());
}

export function pushDiagnostic(
  diagnostics: EvidenceDiagnostic[],
  diagnostic: EvidenceDiagnostic,
): void {
  if (
    diagnostics.some(
      (entry) => entry.code === diagnostic.code && entry.message === diagnostic.message,
    )
  ) {
    return;
  }
  if (diagnostics.length < MAX_DIAGNOSTICS) {
    diagnostics.push(diagnostic);
  }
}

export function resolveQueryRunsRoot(context: EvidenceQueryContext): string {
  if (context.runsRoot !== undefined) {
    return resolve(context.runsRoot);
  }
  if (context.cwd !== undefined) {
    return defaultRunsRoot(resolve(context.cwd));
  }
  throw new TypeError("Evidence query requires either runsRoot or cwd.");
}

export function resolveEvidenceQueryLimits(
  limits: Partial<EvidenceQueryLimits> | undefined,
): EvidenceQueryLimits {
  const pick = (
    value: number | undefined,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(maximum, Math.max(minimum, Math.floor(value)))
      : fallback;

  return {
    maxRuns: pick(limits?.maxRuns, DEFAULT_EVIDENCE_QUERY_LIMITS.maxRuns, 1, 10_000),
    maxEventsPerRun: pick(
      limits?.maxEventsPerRun,
      DEFAULT_EVIDENCE_QUERY_LIMITS.maxEventsPerRun,
      0,
      1_000_000,
    ),
    maxEventBytesPerRun: pick(
      limits?.maxEventBytesPerRun,
      DEFAULT_EVIDENCE_QUERY_LIMITS.maxEventBytesPerRun,
      0,
      1024 * 1024 * 1024,
    ),
    maxLineBytes: pick(
      limits?.maxLineBytes,
      DEFAULT_EVIDENCE_QUERY_LIMITS.maxLineBytes,
      1,
      128 * 1024 * 1024,
    ),
    maxTrackBytes: pick(
      limits?.maxTrackBytes,
      DEFAULT_EVIDENCE_QUERY_LIMITS.maxTrackBytes,
      1,
      64 * 1024 * 1024,
    ),
    maxExcerptBytes: pick(
      limits?.maxExcerptBytes,
      DEFAULT_EVIDENCE_QUERY_LIMITS.maxExcerptBytes,
      16,
      1024 * 1024,
    ),
    deadlineMs: pick(limits?.deadlineMs, DEFAULT_EVIDENCE_QUERY_LIMITS.deadlineMs, 0, 600_000),
  };
}

export function assertSourceSelector(
  artifactPath: string | undefined,
  eventId: string | undefined,
): void {
  if ((artifactPath === undefined) === (eventId === undefined)) {
    throw new TypeError("A source link requires exactly one of artifactPath or eventId.");
  }
  if (artifactPath !== undefined && isSafeEvidenceArtifactPath(artifactPath) === false) {
    throw new TypeError("artifactPath must be a safe run-relative path.");
  }
  if (eventId !== undefined && EVENT_ID_PATTERN.test(eventId) === false) {
    throw new TypeError("eventId must be a safe event identifier.");
  }
}

export function assertSourceRef(sourceRef: EvidenceSourceRef): void {
  if (RUN_ID_PATTERN.test(sourceRef.run.runId) === false) {
    throw new TypeError("The source run id is invalid.");
  }
  assertSourceSelector(sourceRef.artifactPath, sourceRef.eventId);
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    return false;
  }
}
