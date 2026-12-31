/**
 * Front door for the agent-cell capability.
 *
 * The folder is one capability: `schema.ts` owns the published input/output
 * types and shapes, `profiles.ts` owns the single profile catalog and default
 * normalization, `observation-guidance.ts` owns the shared real-surface
 * observation philosophy, `prompts.ts` owns the prompt contract, `worktree.ts`
 * owns managed worktree lifecycle, and `steps.ts`/`workflow.ts` compose the
 * one declared `agentCell` workflow. Callers import this door and never a
 * sibling file.
 */

export { observationGuidance } from "./observation-guidance.js";
export {
  AGENT_CELL_PROFILES,
  type AgentCellProfile,
  isAgentCellProfileId,
  normalizeAgentCellInput,
} from "./profiles.js";
export type {
  AgentCellArtifact,
  AgentCellCheck,
  AgentCellFinding,
  AgentCellInput,
  AgentCellMode,
  AgentCellOutput,
  AgentCellProfileId,
  AgentCellWorktreeInput,
  FindingReviewResult,
} from "./schema.js";
export {
  AGENT_CELL_ARTIFACT_MEDIA_TYPE_MAX_LENGTH,
  AGENT_CELL_ARTIFACT_NAME_MAX_LENGTH,
  AGENT_CELL_ARTIFACT_PATH_MAX_LENGTH,
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  agentCellArtifactJsonSchema,
  agentCellCheckJsonSchema,
  agentCellFindingJsonSchema,
  agentCellFindingsJsonSchema,
  isValidAgentCellChecks,
  isValidAgentCellFindings,
  MAX_AGENT_CELL_CHECKS,
  MAX_AGENT_CELL_FINDINGS,
  normalizeAgentCellChecks,
  normalizeAgentCellFindings,
} from "./schema.js";
export { agentCell } from "./workflow.js";
