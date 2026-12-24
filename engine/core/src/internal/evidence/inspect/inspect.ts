import { join } from "node:path";

import type { Event } from "../../../contracts/events/events.types.js";
import type {
  EvidenceArchiveReader,
  EvidenceLifecycleCycle,
  EvidenceProjectIdentity,
  EvidenceQueryLimits,
  InspectRunEvidenceOptions,
  RunEvidence,
  RunEvidenceInspection,
} from "../../../contracts/evidence/evidence.js";
import { type RunEventsScanResult, scanRunEventsBounded } from "../../run-store/events/events.js";
import { observeRunLock } from "../../run-store/run-lock/run-lock.js";
import {
  resolveContainedRunArtifactPath,
  validateRunIdentifier,
} from "../../run-store/run-store.js";
import {
  classifyRunState,
  type RunStateClassification,
} from "../../run-store/summaries/summaries.js";
import {
  type ArchiveManifestRecord,
  manifestEvidence,
  readArchiveManifest,
} from "../archive/archive.js";
import {
  boundedDiagnostics,
  buildEvidence,
  deriveHotCoverage,
  failureSummary,
  isDirectory,
  lifecycleCycles,
  mergeDiagnostics,
  pendingWaitsFromEvents,
  RUN_ID_PATTERN,
  resolveEvidenceQueryLimits,
  resolveQueryRunsRoot,
  unknownEvidence,
} from "../projection/projection.js";

const retainedEventTypes: ReadonlySet<Event["type"]> = new Set([
  "workflow.started",
  "workflow.completed",
  "workflow.failed",
  "workflow.cancelled",
  "workflow.cancelRequested",
  // Reopen events are required to locate the current lifecycle cycle. Without
  // them an earlier cycle's terminal/cancellation/wait event would be treated
  // as current, disagreeing with the canonical classifier and run summaries.
  "workflow.resumed",
  "workflow.retryStarted",
  // Branch lifecycle events are inputs to the single run-state fold: the
  // classifier needs the folded waiting-branch status to keep cross-cycle
  // sibling waits visible and to match the full-trail classifier.
  "branch.created",
  "branch.statusChanged",
  // Wait scanning resolves a wait by a later same-step/same-branch
  // `step.cancelled`; omitting it would report cancelled waits as pending.
  "step.cancelled",
  "wait.started",
  "wait.satisfied",
  "wait.failed",
]);

const HOT_RUN_CONTAINMENT_FAILURE = {
  code: "unsupported-source",
  message: "The hot run evidence could not be confined to the run directory.",
} as const;

interface InspectedHotRun {
  readonly evidence: RunEvidence;
  readonly classification: RunStateClassification;
  readonly scan: RunEventsScanResult;
  readonly lastTimestamp?: string;
}

/** Inspect one hot or archived run. Never returns raw outputs or transcripts. */
export async function inspectRunEvidence(
  options: InspectRunEvidenceOptions,
): Promise<RunEvidenceInspection> {
  const runsRoot = resolveQueryRunsRoot(options);
  const limits = resolveEvidenceQueryLimits(options.limits);
  const now = options.now ?? (() => new Date());
  const observedAt = now().toISOString();

  if (RUN_ID_PATTERN.test(options.runId) === false) {
    return {
      status: "not-found",
      pendingWaits: [],
      diagnostics: [
        { code: "malformed-record", message: "The run id is not a safe path segment." },
      ],
    };
  }

  let hotRunDir: string;
  try {
    const validated = await validateRunIdentifier(options.runId, {
      cwd: runsRoot,
      runsRoot,
      access: "mutate",
      form: "name",
    });
    hotRunDir = validated.canonicalRunDir;
  } catch {
    return {
      status: "not-found",
      pendingWaits: [],
      diagnostics: [
        {
          code: "unsupported-source",
          message: "The run directory could not be confined to the runs root.",
        },
      ],
    };
  }
  if (await isDirectory(hotRunDir)) {
    const inspected = await inspectHotRun({
      runsRoot,
      runId: options.runId,
      project: options.project,
      limits,
      observedAt,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const pending = pendingWaitsFromEvents(inspected.classification.pendingWaits);
    const failure = failureSummary(inspected.classification.terminalEvent);
    const diagnostics = boundedDiagnostics([
      ...inspected.evidence.execution.diagnostics,
      ...pending.diagnostics,
    ]);
    return {
      status: "found",
      evidence: {
        ...inspected.evidence,
        execution: {
          ...inspected.evidence.execution,
          coverage:
            pending.truncated ||
            diagnostics.length > inspected.evidence.execution.diagnostics.length
              ? "partial"
              : inspected.evidence.execution.coverage,
          diagnostics,
        },
      },
      ...(inspected.lastTimestamp === undefined ? {} : { lastTimestamp: inspected.lastTimestamp }),
      pendingWaits: pending.waits,
      cycles: lifecycleCycles(inspected.scan.events),
      ...(failure === undefined ? {} : { failure }),
      ...(inspected.classification.terminalEvent === undefined
        ? {}
        : { terminalEventId: inspected.classification.terminalEvent.id }),
      ...(inspected.classification.trackStatus === undefined
        ? {}
        : { trackStatus: inspected.classification.trackStatus }),
      diagnostics,
    };
  }

  const record = await readArchiveManifest(runsRoot, options.runId, limits, options.signal);
  if (record.present === false) {
    return {
      status: "not-found",
      pendingWaits: [],
      diagnostics: [
        {
          code: "missing-source",
          message: "Neither a hot run directory nor an archive manifest exists for this run.",
        },
      ],
    };
  }

  const archived = await inspectArchivedRecord({
    runsRoot,
    record,
    project: options.project,
    limits,
    observedAt,
    observedAtForManifest: observedAt,
    ...(options.archive === undefined ? {} : { archive: options.archive }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const pending = pendingWaitsFromEvents(archived.classification?.pendingWaits ?? []);
  const failure = failureSummary(archived.classification?.terminalEvent);
  const diagnostics = boundedDiagnostics([
    ...archived.evidence.execution.diagnostics,
    ...pending.diagnostics,
  ]);

  return {
    status: "found",
    evidence: {
      ...archived.evidence,
      execution: {
        ...archived.evidence.execution,
        coverage: pending.truncated ? "partial" : archived.evidence.execution.coverage,
        diagnostics,
      },
    },
    ...(archived.lastTimestamp === undefined ? {} : { lastTimestamp: archived.lastTimestamp }),
    pendingWaits: pending.waits,
    ...(archived.cycles === undefined ? {} : { cycles: archived.cycles }),
    ...(failure === undefined ? {} : { failure }),
    ...(archived.classification?.terminalEvent === undefined
      ? {}
      : { terminalEventId: archived.classification.terminalEvent.id }),
    ...(archived.classification?.trackStatus === undefined
      ? {}
      : { trackStatus: archived.classification.trackStatus }),
    diagnostics,
  };
}

function failedHotRunInspection(options: {
  readonly runId: string;
  readonly project: EvidenceProjectIdentity;
  readonly observedAt: string;
}): InspectedHotRun {
  const diagnostic = HOT_RUN_CONTAINMENT_FAILURE;
  return {
    evidence: unknownEvidence({
      project: options.project,
      runId: options.runId,
      storage: "unreadable",
      observedAt: options.observedAt,
      diagnostics: [diagnostic],
    }),
    classification: {
      state: "unknown",
      diagnostics: [],
      pendingWaits: [],
      eventCount: 0,
      ownerAlive: false,
    },
    scan: {
      status: "unreadable",
      events: [],
      scannedEvents: 0,
      malformedLines: 0,
      bytesRead: 0,
      nextOffset: 0,
      fileSize: 0,
      complete: false,
      coverage: "unknown",
      diagnostics: [diagnostic],
    },
  };
}

export async function inspectHotRun(options: {
  readonly runsRoot: string;
  readonly runId: string;
  readonly project: EvidenceProjectIdentity;
  readonly limits: EvidenceQueryLimits;
  readonly observedAt: string;
  readonly signal?: AbortSignal;
}): Promise<InspectedHotRun> {
  let runDir: string;
  let eventsFile: string;
  try {
    const validated = await validateRunIdentifier(options.runId, {
      cwd: options.runsRoot,
      runsRoot: options.runsRoot,
      access: "mutate",
      form: "name",
    });
    runDir = validated.canonicalRunDir;
    eventsFile = await resolveContainedRunArtifactPath(runDir, "events.jsonl", {
      canonical: true,
    });
    await resolveContainedRunArtifactPath(runDir, "run.lock", { canonical: true });
  } catch {
    return failedHotRunInspection(options);
  }

  const scan = await scanRunEventsBounded({
    eventsFile,
    maxBytes: options.limits.maxEventBytesPerRun,
    maxLineBytes: options.limits.maxLineBytes,
    maxEvents: options.limits.maxEventsPerRun,
    deadlineMs: options.limits.deadlineMs,
    retain: (event) => retainedEventTypes.has(event.type),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  const lockObservation = await observeRunLock(runDir);
  const classification = await classifyRunState({
    runDir,
    events: scan.events,
    lock: lockObservation.status === "observed" ? lockObservation.lock : null,
    eventsComplete: scan.complete,
  });
  const diagnostics = mergeDiagnostics(scan.diagnostics, classification.diagnostics);
  const coverage = deriveHotCoverage(scan.coverage, lockObservation);
  const evidence = buildEvidence({
    project: options.project,
    runId: options.runId,
    classification,
    storage: "hot",
    coverage,
    diagnostics,
    observedAt: options.observedAt,
  });

  return {
    evidence,
    classification,
    scan,
    ...(scan.lastEvent === undefined ? {} : { lastTimestamp: scan.lastEvent.timestamp }),
  };
}

export async function inspectArchivedRecord(options: {
  readonly runsRoot: string;
  readonly record: ArchiveManifestRecord;
  readonly project: EvidenceProjectIdentity;
  readonly limits: EvidenceQueryLimits;
  readonly observedAt: string;
  readonly observedAtForManifest: string;
  readonly archive?: EvidenceArchiveReader;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly evidence: RunEvidence;
  readonly classification?: RunStateClassification;
  readonly lastTimestamp?: string;
  readonly cycles?: readonly EvidenceLifecycleCycle[];
}> {
  if (options.archive !== undefined) {
    const read = await options.archive.readArchivedRunEvents({
      runsRoot: options.runsRoot,
      runId: options.record.runId,
      limits: options.limits,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (read.status === "ok") {
      const classification = await classifyRunState({
        runDir: join(options.runsRoot, options.record.runId),
        events: read.events,
        lock: null,
        eventsComplete: read.coverage === "complete",
      });
      const diagnostics = mergeDiagnostics(read.diagnostics, classification.diagnostics);
      const evidence = buildEvidence({
        project: options.project,
        runId: options.record.runId,
        classification,
        storage: "archived",
        coverage: read.coverage,
        diagnostics,
        observedAt: options.observedAt,
      });
      return {
        evidence,
        classification,
        ...(classification.lastEvent === undefined
          ? {}
          : { lastTimestamp: classification.lastEvent.timestamp }),
        cycles: lifecycleCycles(read.events),
      };
    }
    return manifestEvidence(options.record, {
      project: options.project,
      observedAt: options.observedAtForManifest,
      extraDiagnostics: read.diagnostics,
    });
  }

  return manifestEvidence(options.record, {
    project: options.project,
    observedAt: options.observedAtForManifest,
    extraDiagnostics: [],
  });
}
