import {
  type ContinuationResult,
  document,
  fail,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import type { DiscoveryStepInput, DraftStepInput } from "../../shared/shared.js";
import {
  ARCHITECTURE_CHARTER_STATE_KEYS,
  type ArchitectureObservation,
  type DiscoveryResult,
  discoveryResult,
  emptyIdLedger,
  incrementDiscoveryFollowUps,
  mergeCoverage,
  recordDiscoveryEvidence,
  recordFollowUpReviewCycle,
  recordInitialReviewCycle,
  renderCoverageMatrix,
  renderDiscoveryReport,
  renderTranscript,
  sortedUnique,
} from "../../shared/shared.js";
import { discoveryPrompt } from "./prompt.js";

export interface DiscoveryStepOptions extends Record<string, unknown> {
  readonly id: "discover" | "discover-follow-up";
  readonly followUp: boolean;
  readonly nextDraft: (input: DraftStepInput) => ContinuationResult;
}

export function createDiscoveryStep(
  options: DiscoveryStepOptions,
): StepFactory<DiscoveryStepInput, DiscoveryResult> {
  // The step id is a literal at each `step(...)` site so the package's routing
  // inventory can read it; a computed id (`step({ id: options.id })`) is
  // invisible to that check. The branch picks the literal and shares one body.
  if (options.id === "discover") {
    return step({ id: "discover" })
      .prompt(discoveryPrompt, {
        agent: "architect",
        mode: "interactive",
        output: discoveryResult,
        requiresHumanTurn: true,
      })
      .do((output, input) => runDiscovery(output, input, false, options.nextDraft));
  }

  return step({ id: "discover-follow-up" })
    .prompt(discoveryPrompt, {
      agent: "architect",
      mode: "interactive",
      output: discoveryResult,
      requiresHumanTurn: true,
    })
    .do((output, input) => runDiscovery(output, input, true, options.nextDraft));
}

async function runDiscovery(
  output: DiscoveryResult,
  input: DiscoveryStepInput,
  followUp: boolean,
  nextDraft: (input: DraftStepInput) => ContinuationResult,
): Promise<ContinuationResult> {
  if (output.humanTurns !== undefined && output.humanTurns < 1) {
    return fail({
      code: "architecture_charter_discovery_human_turn_required",
      message:
        "Architecture discovery requires at least one human turn before it can complete. Ask the user, wait for their reply, and pass the actual count with --human-turns <n>.",
      details: { humanTurns: output.humanTurns },
    });
  }

  const report = await document(
    renderDiscoveryReport({
      mode: input.mode,
      projectName: input.projectName,
      context: input.context,
      terminalRoute: output.terminalRoute,
      observations: mergedObservations(input, output),
      openQuestions: output.openQuestions,
      followUpNumber: input.followUpNumber,
      abortReason: output.abortReason,
      ...(input.discoveryDecision === undefined
        ? {}
        : { sessionReason: input.discoveryDecision.reason }),
    }),
  );
  const transcript = await document(renderTranscript(output.transcript));

  const coverageMerge =
    input.inventory === undefined
      ? undefined
      : mergeCoverage(input.coverage ?? [], output.coverage ?? []);
  const coverageDocument =
    coverageMerge === undefined
      ? undefined
      : await document(
          renderCoverageMatrix(coverageMerge.cells, {
            inventoryPath: input.inventoryDocument?.path,
          }),
        );

  const discovery: DiscoveryResult = {
    ...output,
    observations: mergedObservations(input, output),
    ...(coverageMerge === undefined ? {} : { coverage: coverageMerge.cells }),
  };

  await recordDiscoveryEvidence({
    discovery,
    artifacts: { report, transcript },
  });
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.mode, input.mode);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.projectName, input.projectName ?? null);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.context, input.context ?? null);
  if (input.discoveryDecision !== undefined) {
    await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryDecision, input.discoveryDecision);
  }
  if (input.recon !== undefined) {
    await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.recon, input.recon);
  }
  if (input.compiledResearch !== undefined) {
    await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.research, input.compiledResearch);
  }

  if (followUp) {
    await incrementDiscoveryFollowUps(input.followUpNumber);
  }

  if (output.terminalRoute === "aborted") {
    return fail({
      code: "architecture_charter_discovery_aborted",
      message:
        output.abortReason?.trim() || "Interactive architecture discovery was aborted by the user.",
      details: {
        transcriptPath: transcript.path,
        discoveryReportPath: report.path,
        followUpNumber: input.followUpNumber,
      },
    });
  }

  if (followUp) {
    await recordFollowUpReviewCycle(input.followUpNumber);
  } else {
    await recordInitialReviewCycle();
  }

  const resolvedFromDiscovery = followUp
    ? input.blockingQuestions
        .filter((question) => {
          const current = output.openQuestions.find((candidate) => candidate.id === question.id);
          return (
            current !== undefined &&
            !current.blocksAcceptance &&
            Boolean(current.resolution?.trim())
          );
        })
        .map((question) => question.id)
    : [];

  return nextDraft({
    entryPoint: followUp ? "post-follow-up" : "initial",
    mode: input.mode,
    projectName: input.projectName,
    context: input.context,
    transcript: output.transcript,
    observations: discovery.observations,
    blockingQuestions: input.blockingQuestions,
    latestReview: input.latestReview,
    previousProposal: followUp ? input.previousProposal : undefined,
    idLedger: followUp ? (input.idLedger ?? emptyIdLedger()) : emptyIdLedger(),
    resolvedBlockingIds: sortedUnique([
      ...(input.resolvedBlockingIds ?? []),
      ...resolvedFromDiscovery,
    ]),
    nextFollowUpNumber: followUp ? (input.nextFollowUpNumber ?? 2) : 1,
    draftAttempt: 1,
    reviewCycle: followUp ? (input.reviewCycle ?? 1) + 1 : 1,
    inventory: input.inventory,
    inventoryRef: input.inventoryRef,
    inventorySource: input.inventorySource,
    inventoryDocument: input.inventoryDocument,
    coverage: coverageMerge?.cells,
    coverageDocument,
    recon: input.recon,
    reconDocument: input.reconDocument,
    researchResolutions: input.researchResolutions,
    compiledResearch: input.compiledResearch,
    discoveryDecision: input.discoveryDecision,
    confirmedInferences: mergeInferenceConfirmations(
      input.confirmedInferences,
      output.confirmedInferences,
    ),
  });
}

/**
 * Follow-up discovery returns the complete conversation, but a confirmation
 * from the earlier session must survive unless the follow-up replaces that
 * question's decision.
 */
function mergeInferenceConfirmations(
  prior: DiscoveryResult["confirmedInferences"],
  current: DiscoveryResult["confirmedInferences"],
): NonNullable<DiscoveryResult["confirmedInferences"]> {
  const byQuestionId = new Map<
    string,
    NonNullable<DiscoveryResult["confirmedInferences"]>[number]
  >();
  for (const confirmation of prior ?? []) {
    byQuestionId.set(confirmation.questionId, confirmation);
  }
  for (const confirmation of current ?? []) {
    byQuestionId.set(confirmation.questionId, confirmation);
  }
  return [...byQuestionId.values()];
}

/** Reconnaissance observations survive even if discovery returns a shorter list. */
function mergedObservations(
  input: DiscoveryStepInput,
  output: DiscoveryResult,
): readonly ArchitectureObservation[] {
  const merged = [...(input.recon?.observations ?? []), ...output.observations];
  const seen = new Set<string>();
  return merged.filter((observation) => {
    const key = JSON.stringify(observation);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
