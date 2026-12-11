import { type ContinuationResult, defineWorkflow } from "@trailstep/authoring";
import {
  type ArchitectureCharterInput,
  type ArchitectureCharterOutput,
  architectureCharterInput,
  architectureCharterOutput,
} from "./shared/schemas.js";
import type {
  CheckpointStepInput,
  CompileResearchInput,
  DiscoveryStepInput,
  DraftStepInput,
  ReconStepInput,
  RenderProposalInput,
  ReviewStepInput,
} from "./shared/step-io.types.js";
import {
  type AcceptedArtifactsInput,
  createAcceptedArtifactsStep,
} from "./steps/approval/accepted-step.js";
import {
  type PublishAcceptedArtifactsInput,
  publishAcceptedArtifactsStep,
} from "./steps/approval/published-step.js";
import { createCheckpointStep } from "./steps/approval/step.js";
import { createDiscoveryStep } from "./steps/discover/step.js";
import { createDraftStep } from "./steps/draft/step.js";
import { createInventoryStep } from "./steps/inventory/step.js";
import { createReconStep } from "./steps/recon/step.js";
import { createRenderProposalStep } from "./steps/render/step.js";
import { createCompileResearchStep } from "./steps/research/step.js";
import { createReviewStep } from "./steps/review/step.js";

export type { ArchitectureCharterInput } from "./shared/schemas.js";

const architectureCharterAgents = {
  architect: {
    size: "large",
    thinking: "high",
    description:
      "Runs read-only repository reconnaissance and single-question research, opens the conditional product session, and drafts the structured charter proposal.",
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

function publishEntry(input: PublishAcceptedArtifactsInput): ContinuationResult {
  return publishAcceptedArtifactsStep(input);
}

function followUpEntry(input: DiscoveryStepInput): ContinuationResult {
  return followUpDiscoveryStep(input);
}

function initialDiscoveryEntry(input: DiscoveryStepInput): ContinuationResult {
  return initialDiscoveryStep(input);
}

function compileEntry(input: CompileResearchInput): ContinuationResult {
  return compileResearchStep(input);
}

function reconEntry(input: ReconStepInput): ContinuationResult {
  return reconStep(input);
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
const acceptedArtifactsStep = createAcceptedArtifactsStep({ nextPublish: publishEntry });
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
const compileResearchStep = createCompileResearchStep({
  nextDiscover: initialDiscoveryEntry,
  nextDraft: draftEntry,
});
const reconStep = createReconStep({ nextCompile: compileEntry });
const inventoryStep = createInventoryStep({
  nextDiscover: initialDiscoveryEntry,
  nextRecon: reconEntry,
});

export const architectureCharter = defineWorkflow<
  ArchitectureCharterInput,
  ArchitectureCharterOutput
>({
  id: "architecture-charter",
  description:
    "Runs a non-interactive evidence pass first: brownfield reconnaissance records evidence-linked observations, classifies questions as repository- or human-answerable, researches only blocking evidence-answerable questions in parallel, and compiles the answers. The interactive discovery session is conditional: it runs only when human-only questions remain, no product context is present, or the evidence ledger is incomplete, and it asks only those questions plus confirmation of inference-based answers. Greenfield runs always open the product session. The workflow derives internal seams and drafts a compact, evidence-linked architecture charter proposal covering purpose, patterns, and intended future expansion. Every proposal is rendered before an independent reviewer decides whether it passes, can be revised within a three-draft budget, or needs batched product input. A single consolidated human checkpoint accepts, revises, or aborts the recommended working model, and acceptance renders a separate accepted artifact set and publishes it into an `architecture/` directory at the target project's root so later agents and workflows can read the accepted architecture without the run directory. Nothing writes to the target project before acceptance.",
  inputShape: architectureCharterInput,
  outputShape: architectureCharterOutput,
  agents: architectureCharterAgents,
  start(input) {
    return inventoryStep({
      mode: input.mode,
      projectName: input.projectName,
      context: input.context,
    });
  },
});
