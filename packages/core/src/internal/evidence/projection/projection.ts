import type { Event } from "../../../contracts/events/events.types.js";
import {
  type EvidenceCoverage,
  type EvidenceDiagnostic,
  type EvidenceFailureSummary,
  type EvidenceIdentityQuality,
  type EvidenceLifecycleCycle,
  type EvidencePendingWait,
  type EvidenceProjectIdentity,
  type EvidenceStorageLocation,
  isSafeEvidenceArtifactPath,
  RUN_EVIDENCE_KIND,
  RUN_EVIDENCE_QUERY_PROJECTOR_REVISION,
  RUN_EVIDENCE_SCHEMA_VERSION,
  type RunEvidence,
  type RunEvidenceRunRef,
} from "../../../contracts/evidence/evidence.js";
import { isPlainObject } from "../../../json/json.js";
import {
  findLifecycleTerminalEvent,
  isLifecycleReopenEvent,
  listPendingWaits,
  readWaitAnswerFile,
  waitEventBranchId,
} from "../../run-store/events/events.js";
import type { RunLockObservation } from "../../run-store/run-lock/run-lock.js";
import type { RunStateClassification } from "../../run-store/summaries/summaries.js";
import { boundedDiagnostics } from "./query-context.js";
import { redactSecrets, truncateText } from "./redaction.js";

export {
  assertSourceRef,
  assertSourceSelector,
  boundedDiagnostics,
  isDirectory,
  mergeDiagnostics,
  pushDiagnostic,
  RUN_ID_PATTERN,
  resolveEvidenceQueryLimits,
  resolveQueryRunsRoot,
} from "./query-context.js";
export {
  artifactAccess,
  redactSecrets,
  sanitizeArtifactContent,
  truncateText,
  truncateUtf8,
} from "./redaction.js";

const MAX_PENDING_WAITS = 32;

/**
 * Summarize every lifecycle cycle in the retained trail, oldest first. The
 * classifier only judges the newest cycle; this keeps superseded cycles
 * observable instead of hiding them from an evidence inspection.
 */
export function lifecycleCycles(events: readonly Event[]): readonly EvidenceLifecycleCycle[] {
  if (events.length === 0) {
    return [];
  }

  const cycles: EvidenceLifecycleCycle[] = [];
  let cycleStart = 0;
  let reopenEvent:
    | (Event & { readonly type: "workflow.resumed" | "workflow.retryStarted" })
    | undefined;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined || isLifecycleReopenEvent(event) === false) {
      continue;
    }
    cycles.push(
      buildLifecycleCycle({
        events: events.slice(cycleStart, index),
        index: cycles.length,
        current: false,
        ...(reopenEvent === undefined ? {} : { reopenEvent }),
      }),
    );
    cycleStart = index + 1;
    reopenEvent = event;
  }

  cycles.push(
    buildLifecycleCycle({
      events: events.slice(cycleStart),
      index: cycles.length,
      current: true,
      ...(reopenEvent === undefined ? {} : { reopenEvent }),
    }),
  );
  return cycles;
}

function buildLifecycleCycle(options: {
  readonly events: readonly Event[];
  readonly index: number;
  readonly current: boolean;
  readonly reopenEvent?: Event & { readonly type: "workflow.resumed" | "workflow.retryStarted" };
}): EvidenceLifecycleCycle {
  const terminal = findLifecycleTerminalEvent(options.events);
  const cancelRequested = [...options.events]
    .reverse()
    .find((event) => event.type === "workflow.cancelRequested");
  const reopen = options.reopenEvent;

  return {
    index: options.index,
    current: options.current,
    ...(reopen === undefined
      ? {}
      : {
          reopenedBy: reopen.type,
          reopenedEventId: reopen.id,
          reopenedAt: reopen.timestamp,
        }),
    ...(terminal === undefined
      ? {}
      : { terminalEventId: terminal.event.id, terminalState: terminal.state }),
    ...(cancelRequested === undefined ? {} : { cancelRequestedEventId: cancelRequested.id }),
    pendingWaitCount: listPendingWaits(options.events).length,
  };
}

export function buildEvidence(options: {
  readonly project: EvidenceProjectIdentity;
  readonly runId: string;
  readonly classification: RunStateClassification;
  readonly storage: EvidenceStorageLocation;
  readonly coverage: EvidenceCoverage;
  readonly diagnostics: readonly EvidenceDiagnostic[];
  readonly observedAt: string;
}): RunEvidence {
  return {
    kind: RUN_EVIDENCE_KIND,
    schemaVersion: RUN_EVIDENCE_SCHEMA_VERSION,
    observedAt: options.observedAt,
    projectorRevision: RUN_EVIDENCE_QUERY_PROJECTOR_REVISION,
    run: buildRunRef(options.project, options.runId, options.classification, options.storage),
    execution: {
      state: options.classification.state,
      storage: options.storage,
      coverage: options.coverage,
      diagnostics: boundedDiagnostics(options.diagnostics),
    },
  };
}

function buildRunRef(
  project: EvidenceProjectIdentity,
  runId: string,
  classification: RunStateClassification,
  storage: EvidenceStorageLocation,
): RunEvidenceRunRef {
  const startedEventId = classification.startedEventId;
  const identityQuality: EvidenceIdentityQuality =
    startedEventId === undefined
      ? storage === "archived"
        ? "unknown"
        : "legacy-ambiguous"
      : project.kind === "explicit"
        ? "explicit"
        : "local";

  return {
    project,
    runId,
    identityQuality,
    ...(startedEventId === undefined ? {} : { startedEventId }),
    ...(classification.workflowId === undefined ? {} : { workflowId: classification.workflowId }),
  };
}

export function unknownEvidence(options: {
  readonly project: EvidenceProjectIdentity;
  readonly runId: string;
  readonly storage: EvidenceStorageLocation;
  readonly observedAt: string;
  readonly diagnostics: readonly EvidenceDiagnostic[];
}): RunEvidence {
  return {
    kind: RUN_EVIDENCE_KIND,
    schemaVersion: RUN_EVIDENCE_SCHEMA_VERSION,
    observedAt: options.observedAt,
    projectorRevision: RUN_EVIDENCE_QUERY_PROJECTOR_REVISION,
    run: {
      project: options.project,
      runId: options.runId,
      identityQuality: "unknown",
    },
    execution: {
      state: "unknown",
      storage: options.storage,
      coverage: "unknown",
      diagnostics: boundedDiagnostics(options.diagnostics),
    },
  };
}

/**
 * Derive hot-run coverage from structured source-read outcomes only.
 *
 * Coverage answers one question: were the sources this query inspected observed
 * completely? A state conclusion — `stale-owner`, `cancellation-pending`, a
 * fold status without a terminal event — describes what the bytes mean, not
 * whether they were read, so it must not downgrade coverage.
 *
 * Sources for a hot run are the event trail and the run lock (track snapshots
 * are no longer read).
 *
 * - `unknown` from the event scan means the top-level trail was missing or
 *   unreadable; no other source can make the event source proven.
 * - `partial` from the event scan is a real read/budget/abort gap.
 * - A provably absent source is completely observed (known absence); a
 *   present source that is malformed, truncated or otherwise unreadable is a
 *   read gap even when the event scan is complete.
 */
export function deriveHotCoverage(
  scanCoverage: EvidenceCoverage,
  lockObservation: RunLockObservation,
): EvidenceCoverage {
  if (scanCoverage === "unknown") {
    return "unknown";
  }
  const lockComplete =
    lockObservation.status === "missing" || lockObservation.status === "observed";
  return scanCoverage === "complete" && lockComplete ? "complete" : "partial";
}

export function pendingWaitsFromEvents(events: readonly Event[]): {
  readonly waits: readonly EvidencePendingWait[];
  readonly truncated: boolean;
  readonly diagnostics: readonly EvidenceDiagnostic[];
} {
  const waits = events.slice(0, MAX_PENDING_WAITS).map((event) => {
    const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : "";
    const answerFile = readWaitAnswerFile(event);
    return {
      waitId,
      branchId: waitEventBranchId(event),
      ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
      ...(typeof event.payload.kind === "string" ? { kind: event.payload.kind } : {}),
      ...(answerFile === undefined || isSafeEvidenceArtifactPath(answerFile) === false
        ? {}
        : { answerFile }),
    };
  });
  const truncated = events.length > MAX_PENDING_WAITS;
  return {
    waits,
    truncated,
    diagnostics: truncated
      ? [
          {
            code: "budget-exceeded",
            message: "Pending wait details were capped; more waits are pending.",
          },
        ]
      : [],
  };
}

export function failureSummary(event: Event | undefined): EvidenceFailureSummary | undefined {
  if (event === undefined || event.type !== "workflow.failed") {
    return undefined;
  }
  const failure = event.payload.failure;
  const code =
    isPlainObject(failure) && typeof failure.code === "string"
      ? truncateText(redactSecrets(failure.code), 128)
      : undefined;
  return {
    eventType: event.type,
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    ...(code === undefined ? {} : { code }),
    summary:
      "Failure message omitted from the default evidence DTO; retrieve its event for an excerpt.",
  };
}
