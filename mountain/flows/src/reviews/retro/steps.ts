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
import {
  type EvidenceCoverage,
  type EvidenceCoverageLevel,
  evidenceCoverageFromDigest,
  loadOptionalProjectContext,
} from "../../shared/project-context/project-context.js";
import { loadOptionalProjectFlowStore } from "../reviews.js";
import {
  normalizeRetroArtifacts,
  normalizeRetroInput,
  normalizeRetroObservations,
  normalizeRetroProposals,
} from "./normalize.js";
import { validatePersistedRetroPrepared } from "./prepared-state.js";
import { retroPrompt } from "./prompts.js";
import {
  type NormalizedRetroInput,
  RETRO_FAILURE_CODES,
  RETRO_LIMITS,
  RETRO_STATE_KEYS,
  type RetroAnalysis,
  type RetroInput,
  type RetroOutput,
  type RetroPromptInput,
  retroAnalysisShape,
  retroInput,
} from "./schema.js";

const MAX_BOUNDED_MESSAGE = 300;

interface FinalizeRetroInput extends Record<string, unknown> {
  readonly analysis: RetroAnalysis;
  readonly prepared: RetroPromptInput;
}

export function prepareEvidenceStep(
  input: RetroInput,
): ReturnType<typeof prepareEvidenceStepFactory> {
  return prepareEvidenceStepFactory(input);
}

export type PersistedPreparedRetroRead =
  | { readonly ok: true; readonly value: RetroPromptInput }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Record<string, unknown>;
      };
    };

/**
 * Reads and validates the prepared retro context persisted in `globalState`
 * for completed-step replay. Missing or corrupt state fails typed instead of
 * re-reading disk or live evidence; the reader is passed in so this stays
 * independent of ambient run state.
 */
export async function readPersistedPreparedRetro(
  readPrepared: (key: string) => Promise<unknown>,
): Promise<PersistedPreparedRetroRead> {
  const persisted = await readPrepared(RETRO_STATE_KEYS.prepared);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: {
        code: RETRO_FAILURE_CODES.stateMissing,
        message:
          "Step prepare-evidence is replaying a completed retro, but its persisted prepared retro context is missing. Start a fresh run so prepare-evidence can rebuild the evidence digest.",
        details: { stepId: "prepare-evidence", missingKey: RETRO_STATE_KEYS.prepared },
      },
    };
  }
  const validated = validatePersistedRetroPrepared(persisted);
  if (!validated.ok) {
    return {
      ok: false,
      failure: {
        code: RETRO_FAILURE_CODES.stateInvalid,
        message: `Step prepare-evidence has a corrupt persisted prepared retro context (${validated.reason}). Start a fresh run so prepare-evidence can rebuild the evidence digest.`,
        details: { stepId: "prepare-evidence", reason: validated.reason },
      },
    };
  }
  return { ok: true, value: validated.value };
}

const prepareEvidenceStepFactory = step({
  id: "prepare-evidence",
  title: "Prepare bounded evidence digest for retro",
})
  .display(() => "Preparing bounded retro evidence digest and project flow store context")
  .do(async (input: RetroInput): Promise<ContinuationResult> => {
    if (state.isReplayingCompletedStep) {
      const persisted = await readPersistedPreparedRetro((key) => globalState.get<unknown>(key));
      if (!persisted.ok) {
        return fail(persisted.failure);
      }
      return analyzeStep(persisted.value);
    }

    const diagnostics = retroInput.diagnostics(input);
    if (diagnostics.length > 0) {
      return fail({
        code: RETRO_FAILURE_CODES.invalidInput,
        message: "retro input failed schema validation.",
        details: { diagnostics },
      });
    }
    const normalized = normalizeRetroInput(input);
    const projectDirectory = state.projectCwd ?? state.executionCwd;
    const context = await loadOptionalProjectContext({
      projectDirectory,
      stepId: "prepare-evidence",
    });
    const evidence = await readBoundedEvidence(projectDirectory, normalized);
    const store = await loadOptionalProjectFlowStore(projectDirectory);

    const prepared: RetroPromptInput = {
      input: normalized,
      optionalContext: {
        architectureAvailability: context.architecture.availability,
        ...(context.architecture.section === undefined
          ? {}
          : { architectureSection: context.architecture.section }),
        verificationAvailability: context.verification.availability,
        verificationSection: context.verification.section,
      },
      evidence: {
        digest: evidence.digest,
        coverage: evidence.coverage,
      },
      projectFlows: {
        digest: store.digest,
        availability: store.availability,
      },
    };
    await globalState.set(RETRO_STATE_KEYS.prepared, prepared);
    return analyzeStep(prepared);
  });

const analyzeStep: StepFactory<RetroPromptInput, RetroAnalysis> = step({
  id: "analyze",
  title: "Run bounded retrospective analysis",
})
  .display(
    ({ input }) =>
      `Running retro analysis: ${(input as RetroPromptInput).input.scope ?? "recent runs"}`,
  )
  .prompt<RetroPromptInput, RetroAnalysis>(retroPrompt, {
    agent: "retroAnalyst",
    mode: "working",
    output: retroAnalysisShape,
  })
  .do((analysis, input) => finalizeRetroStepFactory({ analysis, prepared: input }));

const finalizeRetroStepFactory = step({
  id: "finalize-retro",
  title: "Finalize bounded retro output",
})
  .display(() => "Finalizing bounded retro output")
  .do(async (input: FinalizeRetroInput) => {
    const { analysis, prepared } = input;
    const observations = normalizeRetroObservations(analysis.observations);
    const proposals = normalizeRetroProposals(analysis.proposals);
    const artifacts = normalizeRetroArtifacts(analysis.artifacts);
    const summary = boundText(analysis.summary, RETRO_LIMITS.maxSummaryLength).trim();
    const output: RetroOutput = {
      status: analysis.status,
      summary:
        summary.length > 0 ? summary : `Retrospective finished with status ${analysis.status}.`,
      observations: [...observations],
      proposals: [...proposals],
      evidenceCoverage: prepared.evidence.coverage,
      projectFlowStore: prepared.projectFlows.availability,
      ...(artifacts.length === 0 ? {} : { artifacts: [...artifacts] }),
    };
    return done(output, {
      message: boundText(`Retro ${output.status}: ${output.summary}`, 1_000),
    });
  });

interface EvidenceDigestLike {
  readonly entries: readonly RunEvidenceDigestEntry[];
  readonly coverage: EvidenceCoverageLevel;
  readonly truncated: boolean;
  readonly diagnostics: readonly { readonly code: string; readonly message?: string }[];
}

async function readBoundedEvidence(
  projectDirectory: string | undefined,
  input: NormalizedRetroInput,
): Promise<{ readonly digest: string; readonly coverage: EvidenceCoverage }> {
  if (projectDirectory === undefined || projectDirectory.trim().length === 0) {
    return degradedEvidence(
      "No project directory was available for bounded evidence queries.",
      "missing-source",
      input,
    );
  }

  try {
    const result = await readRunEvidenceDigest({
      projectDirectory,
      limit: input.limit,
      ...(input.since === undefined ? {} : { since: input.since }),
      ...(input.workflowId === undefined ? {} : { workflowId: input.workflowId }),
    });
    return assembleEvidenceDigest(result, input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return degradedEvidence(
      `Bounded evidence query failed (${boundText(message, MAX_BOUNDED_MESSAGE)}).`,
      "unreadable-source",
      input,
    );
  }
}

function degradedEvidence(
  message: string,
  code: string,
  input: NormalizedRetroInput,
): { readonly digest: string; readonly coverage: EvidenceCoverage } {
  const coverage: EvidenceCoverage = {
    entries: 0,
    truncated: false,
    coverage: "unknown",
    diagnostics: [{ code, message: boundText(message, MAX_BOUNDED_MESSAGE) }],
  };
  const digest = boundDigest(
    [
      "## Recent run evidence",
      "",
      "Coverage: unknown (truncated: no, entries: 0)",
      queryLine(input),
      message,
      "Treat run evidence as unknown and report that gap instead of inventing runs.",
    ].join("\n"),
    RETRO_LIMITS.maxEvidenceDigestLength,
  );
  return { digest, coverage };
}

function assembleEvidenceDigest(
  digest: EvidenceDigestLike,
  input: NormalizedRetroInput,
): { readonly digest: string; readonly coverage: EvidenceCoverage } {
  const coverage = evidenceCoverageFromDigest({
    entries: digest.entries,
    truncated: digest.truncated,
    coverage: digest.coverage,
    diagnostics: digest.diagnostics,
  });
  const rendered = renderEvidenceDigest({
    entries: digest.entries,
    coverage,
    truncated: digest.truncated,
    diagnostics: digest.diagnostics,
    input,
  });
  return {
    digest: boundDigest(rendered, RETRO_LIMITS.maxEvidenceDigestLength),
    coverage,
  };
}

function renderEvidenceDigest(digest: {
  readonly entries: readonly RunEvidenceDigestEntry[];
  readonly coverage: EvidenceCoverage;
  readonly truncated: boolean;
  readonly diagnostics: readonly { readonly code: string; readonly message?: string }[];
  readonly input: NormalizedRetroInput;
}): string {
  const lines: string[] = [
    "## Recent run evidence",
    "",
    `Coverage: ${digest.coverage.coverage} (truncated: ${digest.truncated ? "yes" : "no"}, entries: ${digest.coverage.entries})`,
    queryLine(digest.input),
  ];
  if (digest.entries.length === 0) {
    lines.push("No runs matched the bounded evidence query.");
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
  if (digest.truncated) {
    lines.push(
      "Explicit truncation marker: the evidence digest was truncated at the bounded query limits; treat coverage as partial and report the gap explicitly.",
    );
  }
  if (digest.coverage.coverage !== "complete") {
    lines.push(
      `Explicit coverage marker: evidence coverage is ${digest.coverage.coverage}; report missing or unreadable evidence instead of inventing runs.`,
    );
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

function queryLine(input: NormalizedRetroInput): string {
  const parts = [`limit=${input.limit}`];
  if (input.since !== undefined) {
    parts.push(`since=${input.since}`);
  }
  if (input.workflowId !== undefined) {
    parts.push(`workflowId=${input.workflowId}`);
  }
  return `Query: ${parts.join(", ")}.`;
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
