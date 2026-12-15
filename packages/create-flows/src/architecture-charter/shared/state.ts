import { type Document, state } from "@trailstep/authoring";

import type { ArchitectureIdLedger } from "./proposal.js";
import type {
  ArchitectureReviewResult,
  ArchitectureRevisionResult,
  DiscoveryResult,
} from "./schemas.js";

export const ARCHITECTURE_CHARTER_STATE_KEYS = {
  mode: "architectureCharter.mode",
  projectName: "architectureCharter.projectName",
  context: "architectureCharter.context",
  discoveryFollowUps: "architectureCharter.discoveryFollowUps",
  discoveryFollowUpLaunches: "architectureCharter.discoveryFollowUpLaunches",
  reviewCycles: "architectureCharter.reviewCycles",
  initialReviewCycleRecorded: "architectureCharter.initialReviewCycleRecorded",
  followUpReviewCycles: "architectureCharter.followUpReviewCycles",
  humanRevisions: "architectureCharter.humanRevisions",
  humanRevisionWaitIds: "architectureCharter.humanRevisionWaitIds",
  checkpointCount: "architectureCharter.checkpointCount",
  latestDiscovery: "architectureCharter.latestDiscovery",
  latestTranscript: "architectureCharter.latestTranscript",
  latestDiscoveryReport: "architectureCharter.latestDiscoveryReport",
  latestProposal: "architectureCharter.latestProposal",
  latestRevisionResult: "architectureCharter.latestRevisionResult",
  latestProposalArtifacts: "architectureCharter.latestProposalArtifacts",
  latestReview: "architectureCharter.latestReview",
  blockingQuestions: "architectureCharter.blockingQuestions",
  idLedger: "architectureCharter.idLedger",
  draftAttempt: "architectureCharter.draftAttempt",
  reviewCycle: "architectureCharter.reviewCycle",
  discoveryDecision: "architectureCharter.discoveryDecision",
  recon: "architectureCharter.recon",
  research: "architectureCharter.research",
  inventoryArtifact: "architectureCharter.inventoryArtifact",
} as const;

export interface DecisionArtifact extends Record<string, unknown> {
  readonly id: string;
  readonly document: Document;
}

export interface ProposalArtifacts extends Record<string, unknown> {
  readonly charter: Document;
  readonly openQuestions: Document;
  readonly decisions: readonly DecisionArtifact[];
}

export interface DiscoveryEvidenceArtifacts extends Record<string, unknown> {
  readonly report: Document;
  readonly transcript: Document;
}

export interface DiscoveryEvidence extends Record<string, unknown> {
  readonly discovery: DiscoveryResult;
  readonly artifacts: DiscoveryEvidenceArtifacts;
}

export async function recordDiscoveryEvidence(evidence: DiscoveryEvidence): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestDiscovery, evidence.discovery);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestTranscript, evidence.artifacts.transcript);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestDiscoveryReport, evidence.artifacts.report);
}

export async function loadLatestDiscovery(): Promise<DiscoveryResult | undefined> {
  return await state.get<DiscoveryResult>(ARCHITECTURE_CHARTER_STATE_KEYS.latestDiscovery);
}

export async function loadLatestDiscoveryArtifacts(): Promise<
  DiscoveryEvidenceArtifacts | undefined
> {
  const report = await state.get<Document>(ARCHITECTURE_CHARTER_STATE_KEYS.latestDiscoveryReport);
  const transcript = await state.get<Document>(ARCHITECTURE_CHARTER_STATE_KEYS.latestTranscript);
  if (!report || !transcript) {
    return undefined;
  }
  return { report, transcript };
}

export async function recordInitialReviewCycle(): Promise<number> {
  const recorded = await state.getPersisted<boolean>(
    ARCHITECTURE_CHARTER_STATE_KEYS.initialReviewCycleRecorded,
  );
  const current = (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles)) ?? 0;
  if (recorded) {
    return current;
  }

  const next = Math.max(current, 1);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles, next);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.initialReviewCycleRecorded, true);
  return next;
}

/**
 * Counts an actually launched follow-up invocation. The step's `.do()` phase
 * only runs after its interactive prompt phase completed, so this is the first
 * durable point at which the invocation is known to have launched. The
 * per-follow-up-number launch ledger keeps same-step replay idempotent.
 */
export async function incrementDiscoveryFollowUps(followUpNumber: number): Promise<number> {
  const launches =
    (await state.getPersisted<readonly number[]>(
      ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUpLaunches,
    )) ?? [];
  const current =
    (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUps)) ?? 0;
  if (launches.includes(followUpNumber)) {
    return current;
  }

  const next = current + 1;
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUps, next);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUpLaunches, [
    ...launches,
    followUpNumber,
  ]);
  return next;
}

export async function recordFollowUpReviewCycle(followUpNumber: number): Promise<number> {
  const recorded =
    (await state.getPersisted<readonly number[]>(
      ARCHITECTURE_CHARTER_STATE_KEYS.followUpReviewCycles,
    )) ?? [];
  const current = (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles)) ?? 0;
  if (recorded.includes(followUpNumber)) {
    return current;
  }

  const next = current + 1;
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles, next);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.followUpReviewCycles, [
    ...recorded,
    followUpNumber,
  ]);
  return next;
}

export interface HumanRevisionCounters extends Record<string, unknown> {
  readonly humanRevisions: number;
  readonly reviewCycles: number;
}

/**
 * Counts a valid human `revise` answer with non-empty notes. The wait id ledger
 * keeps the increment idempotent across same-step crash replay. A human
 * revision starts a fresh review cycle, so both counters advance together.
 */
export async function recordHumanRevision(waitId: string): Promise<HumanRevisionCounters> {
  const waitIds =
    (await state.getPersisted<readonly string[]>(
      ARCHITECTURE_CHARTER_STATE_KEYS.humanRevisionWaitIds,
    )) ?? [];
  const humanRevisions =
    (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.humanRevisions)) ?? 0;
  const reviewCycles = (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles)) ?? 0;
  if (waitIds.includes(waitId)) {
    return { humanRevisions, reviewCycles };
  }

  const nextHumanRevisions = humanRevisions + 1;
  const nextReviewCycles = reviewCycles + 1;
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.humanRevisions, nextHumanRevisions);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles, nextReviewCycles);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.humanRevisionWaitIds, [...waitIds, waitId]);
  return { humanRevisions: nextHumanRevisions, reviewCycles: nextReviewCycles };
}

export async function nextCheckpointWaitId(): Promise<string> {
  const previous = (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.checkpointCount)) ?? 0;
  const next = previous + 1;
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.checkpointCount, next);
  return next === 1 ? "architecture-checkpoint" : `architecture-checkpoint-${next}`;
}

export async function loadDiscoveryFollowUps(): Promise<number> {
  return (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUps)) ?? 0;
}

export async function loadReviewCycles(): Promise<number> {
  return (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles)) ?? 0;
}

export async function loadHumanRevisions(): Promise<number> {
  return (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.humanRevisions)) ?? 0;
}

export interface PersistDraftRevisionInput extends Record<string, unknown> {
  readonly revision: ArchitectureRevisionResult;
  readonly ledger: ArchitectureIdLedger;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
}

export async function persistDraftRevision(input: PersistDraftRevisionInput): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestProposal, input.revision.proposal);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestRevisionResult, input.revision);
  await state.set(
    ARCHITECTURE_CHARTER_STATE_KEYS.blockingQuestions,
    input.revision.proposal.openQuestions.filter(
      (question) => question.blocksAcceptance && !question.resolution?.trim(),
    ),
  );
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.idLedger, input.ledger);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.draftAttempt, input.draftAttempt);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycle, input.reviewCycle);
}

export async function persistProposalArtifacts(artifacts: ProposalArtifacts): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestProposalArtifacts, artifacts);
}

export async function persistReviewResult(review: ArchitectureReviewResult): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestReview, review);
}
