import { defineWorkflow } from "@trailstep/authoring";
import {
  type ProjectReviewInput,
  type ProjectReviewOutput,
  projectReviewInput,
  projectReviewOutput,
} from "./schema.js";
import { prepareReviewStep } from "./steps.js";

export type { ProjectReviewInput, ProjectReviewOutput } from "./schema.js";

const PROJECT_REVIEW_DESCRIPTION =
  "Runs one bounded, read-only project review pass for a selected family (security, architecture, docs, bug-hunt, red-team, review-of-review, or generalization) and returns typed bounded findings using the shared blocking/advisory finding shape. The workflow loads optional `.mountain/` architecture and verification context without failing when they are absent or malformed: missing context degrades to a bounded note and never fails closed, while the orchestrator's strict loaders are unchanged. The review-of-review family reads a bounded run-evidence digest for recent project-review and retro runs (or explicit runIds) through the authoring evidence facade, and the generalization family inspects a bounded listing of `.mountain/flows` when present, reporting absence explicitly as no project flow store yet and proposing promotion candidates with evidence and suggested target/home. The review is read-only on project source and never edits, activates, commits, merges or pushes; findings are advisory typed output only. Input: required `family` and non-empty `scope`; optional bounded `paths`, `context`, `runIds`, and `maxFindings` (1-20, default 20).";

export const projectReview = defineWorkflow<ProjectReviewInput, ProjectReviewOutput>({
  id: "project-review",
  description: PROJECT_REVIEW_DESCRIPTION,
  inputShape: projectReviewInput,
  outputShape: projectReviewOutput,
  agents: {
    reviewer: {
      size: "large",
      thinking: "high",
      description:
        "Read-only project review for the selected family; reports bounded typed findings.",
    },
  },
  start(input) {
    return prepareReviewStep(input);
  },
});
