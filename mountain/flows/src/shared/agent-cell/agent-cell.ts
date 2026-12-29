/**
 * Front door for the agent-cell capability.
 *
 * The folder is one capability: `schema.ts` owns the published input/output
 * types and shapes, `profiles.ts` owns the single profile catalog and default
 * normalization, `prompts.ts` owns the prompt contract, `worktree.ts` owns
 * managed worktree lifecycle, and `steps.ts`/`workflow.ts` compose the one
 * declared `agentCell` workflow. Callers import this door and never a sibling
 * file.
 */

export {
  AGENT_CELL_PROFILES,
  type AgentCellProfile,
  isAgentCellProfileId,
  normalizeAgentCellInput,
} from "./profiles.js";
export type {
  AgentCellArtifact,
  AgentCellInput,
  AgentCellMode,
  AgentCellOutput,
  AgentCellProfileId,
  AgentCellWorktreeInput,
} from "./schema.js";
export { agentCell } from "./workflow.js";
