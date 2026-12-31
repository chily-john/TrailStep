import { resolve } from "node:path";

import {
  type EvidenceDiagnostic,
  type EvidenceQueryContext,
  type EvidenceQueryLimits,
  inspectRunEvidence,
  type ListRunEvidenceOptions,
  listRunEvidence,
  type RunEvidence,
  type RunEvidenceInspection,
} from "@trailstep/core";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_RUN_IDS = 20;
const MAX_DIAGNOSTICS = 16;
const MAX_DIAGNOSTIC_MESSAGE = 300;
const MAX_FAILURE_SUMMARY = 500;

type DigestExecutionState =
  | "active"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "stale"
  | "unknown";

type DigestStorageLocation = "hot" | "archived" | "missing" | "unreadable";
type DigestCoverage = "complete" | "partial" | "unknown";
type DigestDiagnosticCode =
  | "unsupported-version"
  | "malformed-record"
  | "missing-source"
  | "unreadable-source"
  | "changed-source"
  | "partial-coverage"
  | "ambiguous-identity"
  | "budget-exceeded"
  | "stale-owner"
  | "permission-denied"
  | "unsupported-source"
  | "cancellation-pending";
type DigestAvailabilityReason =
  | "disabled"
  | "missing"
  | "unsupported"
  | "malformed"
  | "ambiguous"
  | "permission-denied"
  | "budget-exceeded";

interface DigestDiagnostic {
  readonly code: DigestDiagnosticCode;
  readonly message?: string;
}

type DigestUsage =
  | { readonly state: "known"; readonly value: number }
  | {
      readonly state: "partial";
      readonly value: number;
      readonly reasons: readonly DigestAvailabilityReason[];
    }
  | { readonly state: "unknown"; readonly reasons: readonly DigestAvailabilityReason[] };

interface DigestFailure {
  readonly eventType: string;
  readonly stepId?: string;
  readonly code?: string;
  readonly summary: string;
}

/** Explicit inputs for {@link readRunEvidenceDigest}; never reads ambient env or cwd. */
export interface RunEvidenceDigestOptions {
  /** Project root used to construct the local project identity and default runs root. */
  readonly projectDirectory: string;
  /** Explicit runs root; defaults to `<projectDirectory>/.trailstep/runs` via core. */
  readonly runsRoot?: string;
  readonly since?: string;
  readonly until?: string;
  readonly workflowId?: string;
  readonly state?: readonly DigestExecutionState[];
  /** Maximum returned entries, clamped to 1..50 (default 20). */
  readonly limit?: number;
  /** Explicit run ids to inspect directly, bounded to at most 20. */
  readonly runIds?: readonly string[];
  /** Deterministic observation time; defaults to the core clock. */
  readonly now?: Date;
  /** Bounded subset of the core evidence query budgets, clamped under conservative caps. */
  readonly limits?: {
    readonly maxRuns?: number;
    readonly maxEventsPerRun?: number;
    readonly maxEventBytesPerRun?: number;
    readonly maxLineBytes?: number;
    readonly maxTrackBytes?: number;
    readonly maxExcerptBytes?: number;
    readonly deadlineMs?: number;
  };
}

/** One bounded, JSON-serializable run evidence summary (no raw events or transcripts). */
export interface RunEvidenceDigestEntry {
  readonly runId: string;
  readonly workflowId?: string;
  readonly state: DigestExecutionState;
  readonly storage: DigestStorageLocation;
  readonly coverage: DigestCoverage;
  readonly observedAt: string;
  readonly lastTimestamp?: string;
  readonly usage?: DigestUsage;
  readonly pendingWaitCount: number;
  readonly failure?: DigestFailure;
}

/** Bounded, JSON-serializable result of {@link readRunEvidenceDigest}. */
export interface RunEvidenceDigestResult {
  readonly entries: readonly RunEvidenceDigestEntry[];
  readonly coverage: DigestCoverage;
  readonly truncated: boolean;
  readonly scannedRuns: number;
  readonly archivedRuns: number;
  readonly bytesRead: number;
  readonly diagnostics: readonly DigestDiagnostic[];
}

/**
 * Read a bounded, read-only digest of recent run evidence through the core
 * evidence read lane. Never returns raw event trails or transcripts and offers
 * no mutation seam.
 */
export async function readRunEvidenceDigest(
  options: RunEvidenceDigestOptions,
): Promise<RunEvidenceDigestResult> {
  if (typeof options.projectDirectory !== "string" || options.projectDirectory.trim() === "") {
    throw new TypeError("readRunEvidenceDigest requires a non-empty projectDirectory.");
  }
  if (options.runIds !== undefined && Array.isArray(options.runIds) === false) {
    throw new TypeError("readRunEvidenceDigest option runIds must be an array of strings.");
  }

  const project = { kind: "local" as const, rootRef: resolve(options.projectDirectory) };
  const limits = resolveDigestLimits(options.limits);
  const now = resolveNow(options.now);
  const context = buildQueryContext({
    projectDirectory: options.projectDirectory,
    ...(options.runsRoot === undefined ? {} : { runsRoot: options.runsRoot }),
    project,
    limits,
    ...(now === undefined ? {} : { now }),
  });
  const limit = clampInteger(options.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);

  if (options.runIds !== undefined) {
    return readExplicitRunIds({ runIds: options.runIds, context, limit });
  }

  const listOptions: ListRunEvidenceOptions = {
    ...context,
    limit,
    ...(options.since === undefined ? {} : { since: options.since }),
    ...(options.until === undefined ? {} : { until: options.until }),
    ...(options.workflowId === undefined ? {} : { workflowId: options.workflowId }),
    ...(options.state === undefined ? {} : { state: options.state }),
  };
  const listed = await listRunEvidence(listOptions);

  const entries: RunEvidenceDigestEntry[] = [];
  const inspectionDiagnostics: DigestDiagnostic[] = [];
  for (const listedEvidence of listed.entries) {
    let inspection: RunEvidenceInspection | undefined;
    try {
      inspection = await inspectRunEvidence({ ...context, runId: listedEvidence.run.runId });
    } catch {
      inspectionDiagnostics.push({
        code: "unreadable-source",
        message: "A listed run could not be inspected within the query budget.",
      });
    }
    if (inspection !== undefined) {
      inspectionDiagnostics.push(...inspection.diagnostics);
    }
    const found = inspection?.status === "found" ? inspection : undefined;
    const evidence = found?.evidence ?? listedEvidence;
    entries.push(entryFromEvidence(evidence, found));
  }

  const truncated = listed.truncated;
  const coverage: DigestCoverage =
    listed.coverage === "unknown"
      ? "unknown"
      : truncated ||
          listed.coverage === "partial" ||
          entries.some((entry) => entry.coverage !== "complete")
        ? "partial"
        : "complete";

  return {
    entries,
    coverage,
    truncated,
    scannedRuns: listed.scannedRuns,
    archivedRuns: listed.archivedRuns,
    bytesRead: listed.bytesRead,
    diagnostics: boundDiagnostics([...listed.diagnostics, ...inspectionDiagnostics]),
  };
}

async function readExplicitRunIds(params: {
  readonly runIds: readonly string[];
  readonly context: EvidenceQueryContext;
  readonly limit: number;
}): Promise<RunEvidenceDigestResult> {
  const requested = params.runIds;
  const boundedIds = requested.slice(0, MAX_RUN_IDS);
  let truncated = requested.length > MAX_RUN_IDS;
  const diagnostics: DigestDiagnostic[] = [];
  if (truncated) {
    diagnostics.push({
      code: "budget-exceeded",
      message: "The explicit run id limit was reached; extra run ids were ignored.",
    });
  }

  const entries: RunEvidenceDigestEntry[] = [];
  let skipped = 0;
  for (const runId of boundedIds) {
    if (typeof runId !== "string" || runId.length === 0) {
      skipped += 1;
      diagnostics.push({
        code: "malformed-record",
        message: "A requested run id was not a non-empty string.",
      });
      continue;
    }

    let inspection: RunEvidenceInspection;
    try {
      inspection = await inspectRunEvidence({ ...params.context, runId });
    } catch {
      skipped += 1;
      diagnostics.push({
        code: "unreadable-source",
        message: "A requested run could not be inspected within the query budget.",
      });
      continue;
    }
    diagnostics.push(...inspection.diagnostics);
    if (inspection.status === "found" && inspection.evidence !== undefined) {
      entries.push(entryFromEvidence(inspection.evidence, inspection));
      continue;
    }
    skipped += 1;
    if (inspection.diagnostics.length === 0) {
      diagnostics.push({ code: "missing-source", message: "A requested run was not found." });
    }
  }

  let limited = entries;
  if (entries.length > params.limit) {
    limited = entries.slice(0, params.limit);
    truncated = true;
    diagnostics.push({
      code: "budget-exceeded",
      message: "The result entry limit was reached; more runs matched the query.",
    });
  }

  const coverage: DigestCoverage =
    truncated || skipped > 0 || limited.some((entry) => entry.coverage !== "complete")
      ? "partial"
      : "complete";
  return {
    entries: limited,
    coverage,
    truncated,
    scannedRuns: boundedIds.length,
    archivedRuns: limited.filter((entry) => entry.storage === "archived").length,
    bytesRead: 0,
    diagnostics: boundDiagnostics(diagnostics),
  };
}

function buildQueryContext(params: {
  readonly projectDirectory: string;
  readonly runsRoot?: string;
  readonly project: { readonly kind: "local"; readonly rootRef: string };
  readonly limits: EvidenceQueryLimits;
  readonly now?: () => Date;
}): EvidenceQueryContext {
  if (params.runsRoot !== undefined) {
    return {
      runsRoot: params.runsRoot,
      project: params.project,
      limits: params.limits,
      ...(params.now === undefined ? {} : { now: params.now }),
    };
  }
  return {
    cwd: params.projectDirectory,
    project: params.project,
    limits: params.limits,
    ...(params.now === undefined ? {} : { now: params.now }),
  };
}

function resolveNow(input: Date | undefined): (() => Date) | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (input instanceof Date === false || Number.isNaN(input.getTime())) {
    throw new TypeError("readRunEvidenceDigest option now must be a valid Date.");
  }
  const fixed = input.getTime();
  return () => new Date(fixed);
}

function resolveDigestLimits(limits: RunEvidenceDigestOptions["limits"]): EvidenceQueryLimits {
  return {
    maxRuns: clampInteger(limits?.maxRuns, MAX_LIMIT, 1, MAX_LIMIT),
    maxEventsPerRun: clampInteger(limits?.maxEventsPerRun, 20_000, 0, 20_000),
    maxEventBytesPerRun: clampInteger(
      limits?.maxEventBytesPerRun,
      16 * 1024 * 1024,
      0,
      16 * 1024 * 1024,
    ),
    maxLineBytes: clampInteger(limits?.maxLineBytes, 1024 * 1024, 1, 1024 * 1024),
    maxTrackBytes: clampInteger(limits?.maxTrackBytes, 256 * 1024, 1, 256 * 1024),
    maxExcerptBytes: clampInteger(limits?.maxExcerptBytes, 8 * 1024, 16, 8 * 1024),
    deadlineMs: clampInteger(limits?.deadlineMs, 2_000, 0, 2_000),
  };
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || Number.isFinite(value) === false) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, Math.floor(value)));
}

function entryFromEvidence(
  evidence: RunEvidence,
  inspection: RunEvidenceInspection | undefined,
): RunEvidenceDigestEntry {
  const failure = inspection?.failure === undefined ? undefined : copyFailure(inspection.failure);
  return {
    runId: evidence.run.runId,
    ...(evidence.run.workflowId === undefined ? {} : { workflowId: evidence.run.workflowId }),
    state: evidence.execution.state,
    storage: evidence.execution.storage,
    coverage: evidence.execution.coverage,
    observedAt: evidence.observedAt,
    ...(inspection?.lastTimestamp === undefined ? {} : { lastTimestamp: inspection.lastTimestamp }),
    ...(evidence.usage === undefined ? {} : { usage: copyUsage(evidence.usage) }),
    pendingWaitCount: inspection?.pendingWaits.length ?? 0,
    ...(failure === undefined ? {} : { failure }),
  };
}

function copyFailure(failure: NonNullable<RunEvidenceInspection["failure"]>): DigestFailure {
  return {
    eventType: boundString(failure.eventType, 100),
    ...(failure.stepId === undefined ? {} : { stepId: boundString(failure.stepId, 200) }),
    ...(failure.code === undefined ? {} : { code: boundString(failure.code, 200) }),
    summary: boundString(failure.summary, MAX_FAILURE_SUMMARY),
  };
}

function copyUsage(usage: NonNullable<RunEvidence["usage"]>): DigestUsage {
  if (usage.state === "known") {
    return { state: "known", value: usage.value };
  }
  if (usage.state === "partial") {
    return { state: "partial", value: usage.value, reasons: [...usage.reasons] };
  }
  return { state: "unknown", reasons: [...usage.reasons] };
}

function boundDiagnostics(diagnostics: readonly EvidenceDiagnostic[]): readonly DigestDiagnostic[] {
  const seen = new Set<string>();
  const bounded: DigestDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const message =
      diagnostic.message === undefined
        ? undefined
        : boundString(diagnostic.message, MAX_DIAGNOSTIC_MESSAGE);
    const key = `${diagnostic.code}\u0000${message ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    bounded.push({
      code: diagnostic.code,
      ...(message === undefined ? {} : { message }),
    });
    if (bounded.length === MAX_DIAGNOSTICS) {
      break;
    }
  }
  return bounded;
}

function boundString(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}
