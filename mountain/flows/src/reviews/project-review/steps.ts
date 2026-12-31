import {
  type ContinuationResult,
  done,
  fail,
  globalState,
  type RunEvidenceDigestEntry,
  readRunEvidenceDigest,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import { normalizeAgentCellFindings } from "../../shared/agent-cell/agent-cell.js";
import {
  type EvidenceCoverage,
  type EvidenceCoverageLevel,
  evidenceCoverageFromDigest,
  loadOptionalProjectContext,
} from "../../shared/project-context/project-context.js";
import { loadOptionalProjectFlowStore, type ProjectFlowStoreAvailability } from "../reviews.js";
import { projectReviewPrompt } from "./prompts.js";
import {
  normalizeProjectReviewInput,
  PROJECT_REVIEW_FAILURE_CODES,
  PROJECT_REVIEW_LIMITS,
  PROJECT_REVIEW_STATE_KEYS,
  type ProjectReviewAnalysis,
  type ProjectReviewInput,
  type ProjectReviewOutput,
  type ProjectReviewPromptInput,
  projectReviewAnalysisShape,
  projectReviewInput,
  validatePersistedProjectReviewPrepared,
} from "./schema.js";

const EVIDENCE_PER_WORKFLOW_LIMIT = 10;
const MAX_BOUNDED_MESSAGE = 300;

interface FinalizeReviewInput extends Record<string, unknown> {
  readonly analysis: ProjectReviewAnalysis;
  readonly prepared: ProjectReviewPromptInput;
}

export function prepareReviewStep(
  input: ProjectReviewInput,
): ReturnType<typeof prepareReviewStepFactory> {
  return prepareReviewStepFactory(input);
}

export type PersistedPreparedReviewRead =
  | { readonly ok: true; readonly value: ProjectReviewPromptInput }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Record<string, unknown>;
      };
    };

/**
 * Reads and validates the prepared review context persisted in `globalState`
 * for completed-step replay. Missing or corrupt state fails typed instead of
 * re-reading disk or evidence; the reader is passed in so this stays
 * independent of ambient run state.
 */
export async function readPersistedPreparedReview(
  readPrepared: (key: string) => Promise<unknown>,
): Promise<PersistedPreparedReviewRead> {
  const persisted = await readPrepared(PROJECT_REVIEW_STATE_KEYS.prepared);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: {
        code: PROJECT_REVIEW_FAILURE_CODES.stateMissing,
        message:
          "Step prepare-review is replaying a completed review, but its persisted prepared review context is missing. Start a fresh run so prepare-review can rebuild the context.",
        details: { stepId: "prepare-review", missingKey: PROJECT_REVIEW_STATE_KEYS.prepared },
      },
    };
  }
  const validated = validatePersistedProjectReviewPrepared(persisted);
  if (!validated.ok) {
    return {
      ok: false,
      failure: {
        code: PROJECT_REVIEW_FAILURE_CODES.stateInvalid,
        message: `Step prepare-review has a corrupt persisted prepared review context (${validated.reason}). Start a fresh run so prepare-review can rebuild the context.`,
        details: { stepId: "prepare-review", reason: validated.reason },
      },
    };
  }
  return { ok: true, value: validated.value };
}

const prepareReviewStepFactory = step({
  id: "prepare-review",
  title: "Prepare optional context for project review",
})
  .display(
    ({ input }) =>
      `Preparing project review context (${(input as ProjectReviewInput).family ?? "unknown"} family)`,
  )
  .do(async (input: ProjectReviewInput): Promise<ContinuationResult> => {
    if (state.isReplayingCompletedStep) {
      const persisted = await readPersistedPreparedReview((key) => globalState.get<unknown>(key));
      if (!persisted.ok) {
        return fail(persisted.failure);
      }
      return reviewStep(persisted.value);
    }

    const diagnostics = projectReviewInput.diagnostics(input);
    if (diagnostics.length > 0) {
      return fail({
        code: PROJECT_REVIEW_FAILURE_CODES.invalidInput,
        message: "projectReview input failed schema validation.",
        details: { diagnostics },
      });
    }
    const normalized = normalizeProjectReviewInput(input);
    if (normalized.scope.length === 0) {
      return fail({
        code: PROJECT_REVIEW_FAILURE_CODES.invalidInput,
        message: "projectReview scope must be a non-empty string.",
        details: { field: "scope" },
      });
    }

    const projectDirectory = state.projectCwd ?? state.executionCwd;
    const context = await loadOptionalProjectContext({
      projectDirectory,
      stepId: "prepare-review",
    });

    let evidenceDigest: string | undefined;
    let evidenceCoverage: EvidenceCoverage | undefined;
    let runIds: readonly string[] | undefined;
    if (normalized.family === "review-of-review") {
      const evidence = await prepareReviewOfReviewEvidence(projectDirectory, normalized.runIds);
      evidenceDigest = evidence.digest;
      evidenceCoverage = evidence.coverage;
      runIds = evidence.runIds;
    }

    let projectFlowsDigest: string | undefined;
    let projectFlowStore: ProjectFlowStoreAvailability | undefined;
    if (normalized.family === "generalization") {
      const store = await loadOptionalProjectFlowStore(projectDirectory);
      projectFlowsDigest = store.digest;
      projectFlowStore = store.availability;
    }

    const prepared: ProjectReviewPromptInput = {
      input: normalized,
      architectureAvailability: context.architecture.availability,
      ...(context.architecture.section === undefined
        ? {}
        : { architectureSection: context.architecture.section }),
      verificationAvailability: context.verification.availability,
      verificationSection: context.verification.section,
      ...(evidenceDigest === undefined ? {} : { evidenceDigest }),
      ...(evidenceCoverage === undefined ? {} : { evidenceCoverage }),
      ...(runIds === undefined ? {} : { runIds }),
      ...(projectFlowsDigest === undefined ? {} : { projectFlowsDigest }),
      ...(projectFlowStore === undefined ? {} : { projectFlowStore }),
    };
    await globalState.set(PROJECT_REVIEW_STATE_KEYS.prepared, prepared);
    return reviewStep(prepared);
  });

const reviewStep: StepFactory<ProjectReviewPromptInput, ProjectReviewAnalysis> = step({
  id: "review",
  title: "Run bounded project review analysis",
})
  .display(
    ({ input }) =>
      `Running ${(input as ProjectReviewPromptInput).input.family} review: ${(input as ProjectReviewPromptInput).input.scope}`,
  )
  .prompt<ProjectReviewPromptInput, ProjectReviewAnalysis>(projectReviewPrompt, {
    agent: "reviewer",
    mode: "working",
    output: projectReviewAnalysisShape,
  })
  .do((analysis, input) => finalizeReviewStepFactory({ analysis, prepared: input }));

const finalizeReviewStepFactory = step({
  id: "finalize-review",
  title: "Finalize bounded project review output",
})
  .display(
    ({ input }) =>
      `Finalizing ${(input as FinalizeReviewInput).prepared.input.family} review output`,
  )
  .do(async (input: FinalizeReviewInput) => {
    const { analysis, prepared } = input;
    const findings = normalizeAgentCellFindings(analysis.findings).slice(
      0,
      prepared.input.maxFindings,
    );
    const summary = boundText(analysis.summary, PROJECT_REVIEW_LIMITS.maxSummaryLength);
    const output: ProjectReviewOutput = {
      status: analysis.status,
      family: prepared.input.family,
      summary:
        summary.length > 0
          ? summary
          : `Project review (${prepared.input.family}) finished with status ${analysis.status}.`,
      findings: [...findings],
      ...(prepared.evidenceCoverage === undefined
        ? {}
        : { evidenceCoverage: prepared.evidenceCoverage }),
      ...(prepared.runIds === undefined ? {} : { runIds: [...prepared.runIds] }),
      ...(prepared.projectFlowStore === undefined
        ? {}
        : { projectFlowStore: prepared.projectFlowStore }),
    };
    return done(output, {
      message: boundText(
        `Project review (${output.family}) ${output.status}: ${output.summary}`,
        1_000,
      ),
    });
  });

interface EvidenceDigestLike {
  readonly entries: readonly RunEvidenceDigestEntry[];
  readonly coverage: EvidenceCoverageLevel;
  readonly truncated: boolean;
  readonly diagnostics: readonly { readonly code: string; readonly message?: string }[];
  readonly scannedRuns: number;
  readonly archivedRuns: number;
  readonly bytesRead: number;
}

async function prepareReviewOfReviewEvidence(
  projectDirectory: string | undefined,
  explicitRunIds: readonly string[] | undefined,
): Promise<{
  readonly digest: string;
  readonly coverage: EvidenceCoverage;
  readonly runIds: readonly string[];
}> {
  if (projectDirectory === undefined || projectDirectory.trim().length === 0) {
    return degradedEvidence(
      "No project directory was available for bounded evidence queries.",
      "missing-source",
    );
  }

  try {
    if (explicitRunIds !== undefined && explicitRunIds.length > 0) {
      const result = await readRunEvidenceDigest({
        projectDirectory,
        runIds: [...explicitRunIds],
      });
      return assembleEvidenceDigest(result);
    }
    const [reviewRuns, retroRuns] = await Promise.all([
      readRunEvidenceDigest({
        projectDirectory,
        workflowId: "project-review",
        limit: EVIDENCE_PER_WORKFLOW_LIMIT,
      }),
      readRunEvidenceDigest({
        projectDirectory,
        workflowId: "retro",
        limit: EVIDENCE_PER_WORKFLOW_LIMIT,
      }),
    ]);
    return assembleEvidenceDigest(mergeEvidenceDigests([reviewRuns, retroRuns]));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return degradedEvidence(
      `Bounded evidence query failed (${boundText(message, MAX_BOUNDED_MESSAGE)}).`,
      "unreadable-source",
    );
  }
}

function degradedEvidence(
  message: string,
  code: string,
): {
  readonly digest: string;
  readonly coverage: EvidenceCoverage;
  readonly runIds: readonly string[];
} {
  const coverage: EvidenceCoverage = {
    entries: 0,
    truncated: false,
    coverage: "unknown",
    diagnostics: [{ code, message: boundText(message, MAX_BOUNDED_MESSAGE) }],
  };
  const digest = boundDigest(
    `## Recent review and retro evidence\n\n${message} Treat prior review/retro evidence as unknown and report that gap instead of inventing prior reviews.`,
    PROJECT_REVIEW_LIMITS.maxEvidenceDigestLength,
  );
  return { digest, coverage, runIds: [] };
}

function assembleEvidenceDigest(digest: EvidenceDigestLike): {
  readonly digest: string;
  readonly coverage: EvidenceCoverage;
  readonly runIds: readonly string[];
} {
  const coverage = evidenceCoverageFromDigest({
    entries: digest.entries,
    truncated: digest.truncated,
    coverage: digest.coverage,
    diagnostics: digest.diagnostics,
  });
  const runIds = [...new Set(digest.entries.map((entry) => entry.runId))].slice(
    0,
    PROJECT_REVIEW_LIMITS.maxRunIds,
  );
  const rendered = renderEvidenceDigest({
    entries: digest.entries,
    coverage,
    truncated: digest.truncated,
    diagnostics: digest.diagnostics,
  });
  return {
    digest: boundDigest(rendered, PROJECT_REVIEW_LIMITS.maxEvidenceDigestLength),
    coverage,
    runIds,
  };
}

function mergeEvidenceDigests(digests: readonly EvidenceDigestLike[]): EvidenceDigestLike {
  const entriesById = new Map<string, RunEvidenceDigestEntry>();
  const diagnostics: { readonly code: string; readonly message?: string }[] = [];
  let truncated = false;
  let anyPartial = false;
  let anyUnknown = false;
  let scannedRuns = 0;
  let archivedRuns = 0;
  let bytesRead = 0;
  for (const digest of digests) {
    for (const entry of digest.entries) {
      if (!entriesById.has(entry.runId)) {
        entriesById.set(entry.runId, entry);
      }
    }
    diagnostics.push(...digest.diagnostics);
    truncated = truncated || digest.truncated;
    anyPartial = anyPartial || digest.coverage === "partial";
    anyUnknown = anyUnknown || digest.coverage === "unknown";
    scannedRuns += digest.scannedRuns;
    archivedRuns += digest.archivedRuns;
    bytesRead += digest.bytesRead;
  }
  const entries = [...entriesById.values()].sort((left, right) =>
    left.runId.localeCompare(right.runId),
  );
  const coverage: EvidenceCoverageLevel = anyUnknown
    ? "unknown"
    : truncated || anyPartial || entries.some((entry) => entry.coverage !== "complete")
      ? "partial"
      : "complete";
  return {
    entries,
    coverage,
    truncated,
    diagnostics,
    scannedRuns,
    archivedRuns,
    bytesRead,
  };
}

function renderEvidenceDigest(digest: {
  readonly entries: readonly RunEvidenceDigestEntry[];
  readonly coverage: EvidenceCoverage;
  readonly truncated: boolean;
  readonly diagnostics: readonly { readonly code: string; readonly message?: string }[];
}): string {
  const lines: string[] = [
    "## Recent review and retro evidence",
    "",
    `Coverage: ${digest.coverage.coverage} (truncated: ${digest.truncated ? "yes" : "no"}, entries: ${digest.coverage.entries})`,
  ];
  if (digest.entries.length === 0) {
    lines.push("No project-review or retro runs matched the bounded evidence query.");
  } else {
    lines.push("Entries (bounded):");
    for (const entry of digest.entries) {
      const parts = [
        `runId=${entry.runId}`,
        ...(entry.workflowId === undefined ? [] : [`workflowId=${entry.workflowId}`]),
        `state=${entry.state}`,
        `storage=${entry.storage}`,
        `coverage=${entry.coverage}`,
        `observedAt=${entry.observedAt}`,
        ...(entry.lastTimestamp === undefined ? [] : [`lastTimestamp=${entry.lastTimestamp}`]),
        `pendingWaits=${entry.pendingWaitCount}`,
        ...(entry.failure === undefined
          ? []
          : [`failure=${entry.failure.eventType}: ${entry.failure.summary}`]),
      ];
      lines.push(`- ${boundText(parts.join(" "), 800)}`);
    }
  }
  if (digest.diagnostics.length > 0) {
    lines.push("Diagnostics:");
    for (const diagnostic of digest.diagnostics) {
      lines.push(
        `- ${boundText(
          diagnostic.message === undefined
            ? diagnostic.code
            : `${diagnostic.code}: ${diagnostic.message}`,
          400,
        )}`,
      );
    }
  }
  return lines.join("\n");
}

function boundDigest(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  const suffix = "\n...(digest truncated)";
  return text.slice(0, Math.max(0, maxLength - suffix.length)) + suffix;
}

function boundText(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}
