import { resolve } from "node:path";

import type { Event } from "../../../contracts/events/events.types.js";
import type {
  EvidenceQueryLimits,
  EvidenceSourceRef,
  RetrieveEvidenceOptions,
  RetrieveEvidenceResult,
} from "../../../contracts/evidence/evidence.js";
import { isPlainObject } from "../../../json/json.js";
import { readBoundedTextFile, scanRunEventsBounded } from "../../run-store/events/events.js";
import {
  resolveContainedRunArtifactPath,
  validateRunIdentifier,
} from "../../run-store/run-store.js";
import { type ArchiveManifestRecord, readArchiveManifest } from "../archive/archive.js";
import {
  artifactAccess,
  assertSourceRef,
  boundedDiagnostics,
  isDirectory,
  redactSecrets,
  resolveEvidenceQueryLimits,
  sanitizeArtifactContent,
  truncateText,
  truncateUtf8,
} from "../projection/projection.js";

const CONTAINMENT_FAILURE = {
  code: "unsupported-source",
  message: "The evidence source path could not be confined to the evidence directory.",
} as const;

function containmentUnavailable(sourceRef: EvidenceSourceRef): RetrieveEvidenceResult {
  return {
    status: "unavailable",
    sourceRef,
    storage: "hot",
    diagnostics: [CONTAINMENT_FAILURE],
  };
}

/** Retrieve one bounded, redacted, allowlisted excerpt for a stable source ref. */
export async function retrieveEvidence(
  options: RetrieveEvidenceOptions,
): Promise<RetrieveEvidenceResult> {
  const runsRoot = resolve(options.runsRoot);
  const limits = resolveEvidenceQueryLimits(options.limits);
  const sourceRef = options.sourceRef;

  try {
    assertSourceRef(sourceRef);
  } catch {
    return {
      status: "unavailable",
      sourceRef,
      storage: "missing",
      diagnostics: [
        { code: "malformed-record", message: "The evidence source reference is invalid." },
      ],
    };
  }

  const runId = sourceRef.run.runId;
  let hotRunDir: string;
  try {
    const validated = await validateRunIdentifier(runId, {
      cwd: runsRoot,
      runsRoot,
      access: "mutate",
      form: "name",
    });
    hotRunDir = validated.canonicalRunDir;
  } catch {
    return containmentUnavailable(sourceRef);
  }
  if (await isDirectory(hotRunDir)) {
    return retrieveHotEvidence({ hotRunDir, sourceRef, limits, options });
  }

  const record = await readArchiveManifest(runsRoot, runId, limits, options.signal);
  if (record.present === false) {
    return {
      status: "unavailable",
      sourceRef,
      storage: "missing",
      diagnostics: [
        { code: "missing-source", message: "The run does not exist in hot or archive storage." },
      ],
    };
  }
  return retrieveArchivedEvidence({ runsRoot, record, sourceRef, limits, options });
}

async function retrieveHotEvidence(options: {
  readonly hotRunDir: string;
  readonly sourceRef: EvidenceSourceRef;
  readonly limits: EvidenceQueryLimits;
  readonly options: RetrieveEvidenceOptions;
}): Promise<RetrieveEvidenceResult> {
  if (options.sourceRef.eventId !== undefined) {
    let eventsFile: string;
    try {
      eventsFile = await resolveContainedRunArtifactPath(options.hotRunDir, "events.jsonl", {
        canonical: true,
      });
    } catch {
      return containmentUnavailable(options.sourceRef);
    }
    const scan = await scanRunEventsBounded({
      eventsFile,
      maxBytes: options.limits.maxEventBytesPerRun,
      maxLineBytes: options.limits.maxLineBytes,
      maxEvents: options.limits.maxEventsPerRun,
      deadlineMs: options.limits.deadlineMs,
      retain: (event) => event.id === options.sourceRef.eventId,
      ...(options.options.signal === undefined ? {} : { signal: options.options.signal }),
    });
    const event = scan.events.find((candidate) => candidate.id === options.sourceRef.eventId);
    if (event === undefined) {
      return {
        status: "unavailable",
        sourceRef: options.sourceRef,
        storage: scan.status === "missing" ? "missing" : "hot",
        diagnostics: boundedDiagnostics([
          ...scan.diagnostics,
          ...(scan.complete
            ? [
                {
                  code: "missing-source" as const,
                  message: "The referenced event id was not found in the run trail.",
                },
              ]
            : []),
        ]),
      };
    }
    const excerpt = eventExcerpt(event, options.limits.maxExcerptBytes);
    return {
      status: "ok",
      sourceRef: options.sourceRef,
      storage: "hot",
      mediaType: "application/json",
      excerpt: excerpt.text,
      truncated: excerpt.truncated,
      redacted: true,
      bytesRead: scan.bytesRead,
      diagnostics: boundedDiagnostics(scan.diagnostics),
    };
  }

  const artifactPath = options.sourceRef.artifactPath;
  if (artifactPath === undefined) {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "hot",
      diagnostics: [{ code: "malformed-record", message: "The source reference has no selector." }],
    };
  }

  const access = artifactAccess(artifactPath);
  if (access === "denied") {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "hot",
      diagnostics: [
        {
          code: "unsupported-source",
          message: "The artifact path is not in the default evidence allowlist.",
        },
      ],
    };
  }

  let containedArtifactPath: string;
  try {
    containedArtifactPath = await resolveContainedRunArtifactPath(options.hotRunDir, artifactPath, {
      canonical: true,
    });
  } catch {
    return containmentUnavailable(options.sourceRef);
  }

  const read = await readBoundedTextFile(containedArtifactPath, {
    maxBytes: options.limits.maxExcerptBytes + 1,
    ...(options.options.signal === undefined ? {} : { signal: options.options.signal }),
  });
  if (read.status !== "ok") {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: read.status === "missing" ? "missing" : "unreadable",
      diagnostics: [
        read.status === "missing"
          ? { code: "missing-source", message: "The referenced run artifact does not exist." }
          : { code: "unreadable-source", message: "The referenced run artifact is unreadable." },
      ],
    };
  }
  if (read.aborted) {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "hot",
      diagnostics: [{ code: "budget-exceeded", message: "Reading the artifact was aborted." }],
    };
  }

  const sanitized = sanitizeArtifactContent(artifactPath, access, read.text, {
    maxBytes: options.limits.maxExcerptBytes,
    sourceTruncated: read.truncated,
  });
  return {
    status: "ok",
    sourceRef: options.sourceRef,
    storage: "hot",
    mediaType: access === "json" ? "application/json" : "text/plain",
    excerpt: sanitized.text,
    truncated: sanitized.truncated,
    redacted: sanitized.redacted,
    bytesRead: read.bytesRead,
    diagnostics: [],
  };
}

async function retrieveArchivedEvidence(options: {
  readonly runsRoot: string;
  readonly record: ArchiveManifestRecord;
  readonly sourceRef: EvidenceSourceRef;
  readonly limits: EvidenceQueryLimits;
  readonly options: RetrieveEvidenceOptions;
}): Promise<RetrieveEvidenceResult> {
  if (options.options.archive === undefined) {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "archived",
      diagnostics: [
        {
          code: "unsupported-source",
          message: "Archived evidence retrieval requires the A4b archive reader.",
        },
      ],
    };
  }

  if (options.sourceRef.eventId !== undefined) {
    const read = await options.options.archive.readArchivedRunEvents({
      runsRoot: options.runsRoot,
      runId: options.record.runId,
      limits: options.limits,
      ...(options.options.signal === undefined ? {} : { signal: options.options.signal }),
    });
    if (read.status !== "ok") {
      return {
        status: "unavailable",
        sourceRef: options.sourceRef,
        storage: "archived",
        diagnostics: boundedDiagnostics([...options.record.diagnostics, ...read.diagnostics]),
      };
    }
    const event = read.events.find((candidate) => candidate.id === options.sourceRef.eventId);
    if (event === undefined) {
      return {
        status: "unavailable",
        sourceRef: options.sourceRef,
        storage: "archived",
        diagnostics: [
          {
            code: "missing-source",
            message: "The referenced event id was not found in the archived trail.",
          },
        ],
      };
    }
    const excerpt = eventExcerpt(event, options.limits.maxExcerptBytes);
    return {
      status: "ok",
      sourceRef: options.sourceRef,
      storage: "archived",
      mediaType: "application/json",
      excerpt: excerpt.text,
      truncated: excerpt.truncated,
      redacted: true,
      bytesRead: 0,
      diagnostics: boundedDiagnostics(read.diagnostics),
    };
  }

  const artifactPath = options.sourceRef.artifactPath;
  if (artifactPath === undefined) {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "archived",
      diagnostics: [{ code: "malformed-record", message: "The source reference has no selector." }],
    };
  }
  const access = artifactAccess(artifactPath);
  if (access === "denied") {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "archived",
      diagnostics: [
        {
          code: "unsupported-source",
          message: "The artifact path is not in the default evidence allowlist.",
        },
      ],
    };
  }

  const read = await options.options.archive.readArchivedArtifact({
    runsRoot: options.runsRoot,
    runId: options.record.runId,
    artifactPath,
    maxBytes: options.limits.maxExcerptBytes + 1,
    ...(options.options.signal === undefined ? {} : { signal: options.options.signal }),
  });
  if (read.status !== "ok") {
    return {
      status: "unavailable",
      sourceRef: options.sourceRef,
      storage: "archived",
      diagnostics: boundedDiagnostics([...options.record.diagnostics, ...read.diagnostics]),
    };
  }

  const sanitized = sanitizeArtifactContent(artifactPath, access, read.content, {
    maxBytes: options.limits.maxExcerptBytes,
    sourceTruncated: read.truncated,
  });
  return {
    status: "ok",
    sourceRef: options.sourceRef,
    storage: "archived",
    mediaType: access === "json" ? "application/json" : "text/plain",
    excerpt: sanitized.text,
    truncated: sanitized.truncated,
    redacted: sanitized.redacted,
    bytesRead: 0,
    diagnostics: boundedDiagnostics(read.diagnostics),
  };
}

function eventExcerpt(
  event: Event,
  maxBytes: number,
): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const payload: Record<string, unknown> = {};
  for (const key of [
    "branchId",
    "waitId",
    "kind",
    "attempt",
    "maxAttempts",
    "phaseIndex",
    "stepIndex",
    "reasonCode",
  ]) {
    const value = event.payload[key];
    if (typeof value === "string") {
      payload[key] = truncateText(redactSecrets(value), 256);
    } else if (typeof value === "number" || typeof value === "boolean") {
      payload[key] = value;
    }
  }
  if (typeof event.payload.message === "string") {
    payload.message = truncateText(redactSecrets(event.payload.message), 1024);
  }
  const failure = event.payload.failure;
  if (isPlainObject(failure)) {
    payload.failure = {
      ...(typeof failure.code === "string"
        ? { code: truncateText(redactSecrets(failure.code), 128) }
        : {}),
      ...(typeof failure.message === "string"
        ? { message: truncateText(redactSecrets(failure.message), 512) }
        : {}),
    };
  }

  const projection = {
    id: event.id,
    type: event.type,
    timestamp: event.timestamp,
    runId: event.runId,
    workflowId: event.workflowId,
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    payload,
  };
  const json = JSON.stringify(projection, null, 2);
  const text = truncateUtf8(json, maxBytes);
  return { text, truncated: text !== json };
}
