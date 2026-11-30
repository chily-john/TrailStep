import { type Document, state } from "@trailstep/authoring";

import { type ArchitectureIdLedger, emptyIdLedger, sortedUnique } from "./proposal.js";
import type {
  ArchitectureProposal,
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
  latestDiscovery: "architectureCharter.latestDiscovery",
  latestTranscript: "architectureCharter.latestTranscript",
  latestDiscoveryReport: "architectureCharter.latestDiscoveryReport",
  latestProposal: "architectureCharter.latestProposal",
  latestRevisionResult: "architectureCharter.latestRevisionResult",
  latestProposalArtifacts: "architectureCharter.latestProposalArtifacts",
  latestReview: "architectureCharter.latestReview",
  blockingQuestions: "architectureCharter.blockingQuestions",
  pendingFollowUpBlockingIds: "architectureCharter.pendingFollowUpBlockingIds",
  resolvedBlockingIds: "architectureCharter.resolvedBlockingIds",
  idLedger: "architectureCharter.idLedger",
  draftAttempt: "architectureCharter.draftAttempt",
  reviewCycle: "architectureCharter.reviewCycle",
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

export async function loadDiscoveryFollowUps(): Promise<number> {
  return (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.discoveryFollowUps)) ?? 0;
}

export async function loadReviewCycles(): Promise<number> {
  return (await state.get<number>(ARCHITECTURE_CHARTER_STATE_KEYS.reviewCycles)) ?? 0;
}

export async function loadResolvedBlockingIds(): Promise<readonly string[]> {
  return (
    (await state.get<readonly string[]>(ARCHITECTURE_CHARTER_STATE_KEYS.resolvedBlockingIds)) ?? []
  );
}

export async function addResolvedBlockingIds(ids: readonly string[]): Promise<readonly string[]> {
  const existing = await loadResolvedBlockingIds();
  const next = sortedUnique([...existing, ...ids]);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.resolvedBlockingIds, next);
  return next;
}

export async function loadPendingFollowUpBlockingIds(): Promise<readonly string[]> {
  return (
    (await state.get<readonly string[]>(
      ARCHITECTURE_CHARTER_STATE_KEYS.pendingFollowUpBlockingIds,
    )) ?? []
  );
}

export async function setPendingFollowUpBlockingIds(ids: readonly string[]): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.pendingFollowUpBlockingIds, ids);
}

export async function clearPendingFollowUpBlockingIds(): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.pendingFollowUpBlockingIds, []);
}

export async function loadIdLedger(): Promise<ArchitectureIdLedger> {
  return (
    (await state.get<ArchitectureIdLedger>(ARCHITECTURE_CHARTER_STATE_KEYS.idLedger)) ??
    emptyIdLedger()
  );
}

export async function loadLatestProposal(): Promise<ArchitectureProposal | undefined> {
  return await state.get<ArchitectureProposal>(ARCHITECTURE_CHARTER_STATE_KEYS.latestProposal);
}

export interface PersistDraftResultInput extends Record<string, unknown> {
  readonly revision: ArchitectureRevisionResult;
  readonly ledger: ArchitectureIdLedger;
  readonly artifacts: ProposalArtifacts;
  readonly draftAttempt: number;
  readonly reviewCycle: number;
}

export async function persistDraftResult(input: PersistDraftResultInput): Promise<void> {
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestProposal, input.revision.proposal);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestRevisionResult, input.revision);
  await state.set(ARCHITECTURE_CHARTER_STATE_KEYS.latestProposalArtifacts, input.artifacts);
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

/**
 * A question that triggered the last follow-up and is now absent or
 * non-blocking is resolved. Recording it here prevents a later revision from
 * reintroducing it as blocking to manufacture another review reset.
 */
export async function recordResolvedFromProposal(
  proposal: ArchitectureProposal,
): Promise<readonly string[]> {
  const pending = await loadPendingFollowUpBlockingIds();
  const resolved = pending.filter((id) => {
    const question = proposal.openQuestions.find((candidate) => candidate.id === id);
    return (
      question === undefined || (!question.blocksAcceptance && Boolean(question.resolution?.trim()))
    );
  });
  if (resolved.length === 0) {
    return await loadResolvedBlockingIds();
  }
  return await addResolvedBlockingIds(resolved);
}

export async function recordResolvedFromDiscovery(
  discovery: DiscoveryResult,
): Promise<readonly string[]> {
  const pending = await loadPendingFollowUpBlockingIds();
  const resolved = pending.filter((id) => {
    const question = discovery.openQuestions.find((candidate) => candidate.id === id);
    return (
      question !== undefined && !question.blocksAcceptance && Boolean(question.resolution?.trim())
    );
  });
  if (resolved.length === 0) {
    return await loadResolvedBlockingIds();
  }
  return await addResolvedBlockingIds(resolved);
}
