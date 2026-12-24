import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  type EvidenceSourceRef,
  isSafeEvidenceArtifactPath,
  type ResolvedEvidenceSourceLink,
  type ResolveSourceLinkOptions,
} from "../../../contracts/evidence/evidence.js";
import { isNodeError } from "../../../json/json.js";
import { scanRunEventsBounded } from "../../run-store/events/events.js";
import {
  resolveContainedRunArtifactPath,
  validateRunIdentifier,
} from "../../run-store/run-store.js";
import { readArchiveManifest } from "../archive/archive.js";
import {
  assertSourceSelector,
  boundedDiagnostics,
  isDirectory,
  RUN_ID_PATTERN,
  resolveEvidenceQueryLimits,
} from "../projection/projection.js";

const CONTAINMENT_FAILURE = {
  code: "unsupported-source",
  message: "The evidence source path could not be confined to the evidence directory.",
} as const;

function containmentRejected(sourceRef: EvidenceSourceRef): ResolvedEvidenceSourceLink {
  return {
    sourceRef,
    storage: "hot",
    exists: false,
    coverage: "unknown",
    diagnostics: [CONTAINMENT_FAILURE],
  };
}

/**
 * Resolve a stable source link. The returned reference contains the scoped run
 * identity and exactly one selector; it never contains a path inside a
 * `.tar.gz` archive, so the link survives archiving.
 */
export async function resolveSourceLink(
  options: ResolveSourceLinkOptions,
): Promise<ResolvedEvidenceSourceLink> {
  assertSourceSelector(options.artifactPath, options.eventId);
  const runId = options.run.runId;
  if (RUN_ID_PATTERN.test(runId) === false) {
    throw new TypeError("The source run id is invalid.");
  }
  const runsRoot = resolve(options.runsRoot);
  const limits = resolveEvidenceQueryLimits(options.limits);
  const selector =
    options.artifactPath === undefined
      ? ({ eventId: options.eventId } as const)
      : ({ artifactPath: options.artifactPath } as const);
  const sourceRef: EvidenceSourceRef = { run: options.run, ...selector };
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
    return containmentRejected(sourceRef);
  }

  if (await isDirectory(hotRunDir)) {
    if (options.artifactPath !== undefined) {
      if (isSafeEvidenceArtifactPath(options.artifactPath) === false) {
        throw new TypeError("artifactPath must be a safe run-relative path.");
      }
      let containedArtifactPath: string;
      try {
        containedArtifactPath = await resolveContainedRunArtifactPath(
          hotRunDir,
          options.artifactPath,
          { canonical: true },
        );
      } catch {
        return containmentRejected(sourceRef);
      }
      try {
        await stat(containedArtifactPath);
        return { sourceRef, storage: "hot", exists: true, coverage: "complete", diagnostics: [] };
      } catch (error) {
        return {
          sourceRef,
          storage: "hot",
          exists: false,
          coverage: "unknown",
          diagnostics: [
            isNodeError(error) && error.code === "ENOENT"
              ? { code: "missing-source", message: "The referenced run artifact does not exist." }
              : {
                  code: "unreadable-source",
                  message: "The referenced run artifact is unreadable.",
                },
          ],
        };
      }
    }

    let eventsFile: string;
    try {
      eventsFile = await resolveContainedRunArtifactPath(hotRunDir, "events.jsonl", {
        canonical: true,
      });
    } catch {
      return containmentRejected(sourceRef);
    }
    const scan = await scanRunEventsBounded({
      eventsFile,
      maxBytes: limits.maxEventBytesPerRun,
      maxLineBytes: limits.maxLineBytes,
      maxEvents: limits.maxEventsPerRun,
      deadlineMs: limits.deadlineMs,
      retain: (event) => event.id === options.eventId,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const exists = scan.events.some((event) => event.id === options.eventId);
    return {
      sourceRef,
      storage: scan.status === "missing" ? "missing" : "hot",
      exists,
      coverage: scan.coverage,
      diagnostics: boundedDiagnostics([
        ...scan.diagnostics,
        ...(exists || scan.complete === false
          ? []
          : [
              {
                code: "missing-source" as const,
                message: "The referenced event id was not found in the run trail.",
              },
            ]),
      ]),
    };
  }

  const record = await readArchiveManifest(runsRoot, runId, limits, options.signal);
  if (record.present) {
    return {
      sourceRef,
      storage: "archived",
      exists: true,
      coverage: "unknown",
      diagnostics: boundedDiagnostics([
        ...record.diagnostics,
        {
          code: "partial-coverage",
          message:
            "Archive source links are stable; artifact/event existence is verified by archive reads.",
        },
      ]),
    };
  }

  return {
    sourceRef,
    storage: "missing",
    exists: false,
    coverage: "unknown",
    diagnostics: [
      { code: "missing-source", message: "The run does not exist in hot or archive storage." },
    ],
  };
}
