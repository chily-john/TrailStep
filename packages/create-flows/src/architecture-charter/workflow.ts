import { type ContinuationResult, defineWorkflow } from "@trailstep/authoring";

import { type AcceptedArtifactsInput, acceptedArtifactsStep } from "./approval/accepted-step.js";
import { type CheckpointStepInput, createCheckpointStep } from "./approval/step.js";
import { createDiscoveryStep, type DiscoveryStepInput } from "./discover/step.js";
import { createDraftStep, type DraftStepInput } from "./draft/step.js";
import { createRenderProposalStep, type RenderProposalInput } from "./render/step.js";
import { createReviewStep, type ReviewStepInput } from "./review/step.js";
import {
  type ArchitectureCharterInput,
  type ArchitectureCharterOutput,
  architectureCharterInput,
  architectureCharterOutput,
} from "./shared/schemas.js";

export type { ArchitectureCharterInput } from "./shared/schemas.js";

const architectureCharterAgents = {
  architect: {
    size: "large",
    thinking: "high",
    description:
      "Performs product-focused architecture discovery and drafts the structured charter proposal.",
  },
  architectureReviewer: {
    size: "large",
    thinking: "high",
    description:
      "Independently reviews the proposal without editing it or approving product tradeoffs.",
  },
} as const;

function draftEntry(input: DraftStepInput): ContinuationResult {
  return draftStep(input);
}

function renderEntry(input: RenderProposalInput): ContinuationResult {
  return renderProposalStep(input);
}

function reviewEntry(input: ReviewStepInput): ContinuationResult {
  return reviewStep(input);
}

function checkpointEntry(input: CheckpointStepInput): ContinuationResult {
  return checkpointStep(input);
}

function acceptedEntry(input: AcceptedArtifactsInput): ContinuationResult {
  return acceptedArtifactsStep(input);
}

function followUpEntry(input: DiscoveryStepInput): ContinuationResult {
  return followUpDiscoveryStep(input);
}

const draftStep = createDraftStep({
  nextDraft: draftEntry,
  nextRender: renderEntry,
});
const renderProposalStep = createRenderProposalStep({
  nextFollowUp: followUpEntry,
  nextReview: reviewEntry,
});
const reviewStep = createReviewStep({
  nextReview: reviewEntry,
  nextDraft: draftEntry,
  nextCheckpoint: checkpointEntry,
});
const checkpointStep = createCheckpointStep({
  nextDraft: draftEntry,
  nextCheckpoint: checkpointEntry,
  nextAccepted: acceptedEntry,
});
const followUpDiscoveryStep = createDiscoveryStep({
  id: "discover-follow-up",
  followUp: true,
  nextDraft: draftEntry,
});
const initialDiscoveryStep = createDiscoveryStep({
  id: "discover",
  followUp: false,
  nextDraft: draftEntry,
});

export const architectureCharter = defineWorkflow<
  ArchitectureCharterInput,
  ArchitectureCharterOutput
>({
  id: "architecture-charter",
  description:
    "Elicits product direction through interactive architecture discovery, derives internal seams, and drafts a compact, evidence-linked architecture charter proposal. Every proposal is rendered before an independent reviewer decides whether it passes, can be revised within a three-draft budget, or needs batched product input. A single consolidated human checkpoint accepts, revises, or aborts the recommended working model, and acceptance renders a separate accepted artifact set. This workflow writes only durable run artifacts and never mutates the target project.",
  inputShape: architectureCharterInput,
  outputShape: architectureCharterOutput,
  agents: architectureCharterAgents,
  start(input) {
    return initialDiscoveryStep({
      mode: input.mode,
      projectName: input.projectName,
      context: input.context,
      blockingQuestions: [],
      followUpNumber: 0,
    });
  },
});
