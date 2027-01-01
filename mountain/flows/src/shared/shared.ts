export { featureImplementationAgents } from "./agent-roles.js";
export type { TakeItAwayInput, TakeItAwayWorkflowOptions } from "./input-schema.js";
export {
  defaultTakeItAwayWorkflowOptions,
  normalizeTakeItAwayWorkflowOptions,
  takeItAwayInput,
} from "./input-schema.js";
export type { TakeItAwayOutput, TakeItAwayPullRequestOutput } from "./output-schema.js";
export { extractStoryTitle, takeItAwayOutput } from "./output-schema.js";
export {
  MAX_IMPLEMENTATION_DOC_REVIEW_ATTEMPTS,
  MAX_STORY_REVIEW_ATTEMPTS,
  MAX_STORY_VALIDATION_ATTEMPTS,
  REVIEW_PASS_THRESHOLD,
  STORY_DOCTOR_VALIDATION_FAILURE_THRESHOLD,
} from "./review-limits.js";
export { STORY_BOUNDARY, STORY_CONTEXT_END, STORY_CONTEXT_START } from "./story-format.js";
export type {
  CreateFlowsWorkflowId,
  DeclaredWorkflowRouting,
  WorkflowRoute,
  WorkflowRoutes,
} from "./workflows.js";
export { workflows } from "./workflows.js";

/**
 * Sanitize a ref/path segment to the repository's managed-worktree identity
 * grammar. Shared by agent-cell worktree creation, orchestrator dispatch
 * identity, and the storage-cleaner convention matcher so the three layers
 * never restate the rule.
 */
export function sanitizeRefSegment(value: string, fallback = "run"): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return sanitized.length > 0 ? sanitized : fallback;
}
