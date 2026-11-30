import { type ContinuationResult, defineWorkflow } from "@trailstep/authoring";

import { createDiscoveryStep, type DiscoveryStepInput } from "./discover/step.js";
import { createDraftStep, type DraftStepInput } from "./draft/step.js";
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

function followUpEntry(input: DiscoveryStepInput): ContinuationResult {
  return followUpDiscoveryStep(input);
}

const draftStep = createDraftStep({ nextFollowUp: followUpEntry });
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
    "Elicits product direction through interactive architecture discovery, derives internal seams, and drafts a compact, evidence-linked architecture charter proposal. Brownfield observations carry source evidence; greenfield discovery treats user direction as authoritative. Blocking product questions are batched into at most two interactive follow-ups. This workflow writes only durable run artifacts and never mutates the target project.",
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
