import { type AgentExecutionConfig, defineWorkflow } from "@trailstep/authoring";
import {
  type AgentCellInput,
  type AgentCellOutput,
  agentCellInputShape,
  agentCellOutputShape,
} from "./schema.js";
import { initializeCellStep } from "./steps.js";

/**
 * Lean execution context for agent-cell turns: all tools, no skills, no MCP, no
 * extensions, with the project's context files loaded. Only rendered for
 * providers whose manifest declares a hygiene capability mapping; other
 * providers keep their current behavior.
 */
const LEAN_CELL_EXECUTION: AgentExecutionConfig = {
  tools: "*",
  skills: [],
  mcp: false,
  extensions: [],
};

const CELL_DESCRIPTION =
  'Runs one bounded agent cell profile inside a single TrailStep branch with run-local rolling memory, typed output, optional parent/human questions, notifications, and managed worktree cleanup. `task` is required; `profile` selects general (default), explorer, planner, plan-reviewer, implementer, reviewer, or validator defaults; `context`, `architecture`, `verification`, `mode`, `cwd`, `maxTurns`, and `summarize` override profile defaults; `worktree` optionally enables a managed git worktree (mutually exclusive with `cwd`). `architecture` and `verification` are caller-supplied pre-rendered markdown sections with their own headings that are rendered verbatim on every turn; the cell never reads `.mountain/` itself. Terminal turns return typed bounded `findings` and `checks` arrays (empty when none), with `provenance: "cell"` for cell-run checks. Invoke more than once in one run only as distinct branches with explicit unique `branchId` options; caller-supplied `worktree.path`/`branch` or the unique per-invocation default keeps managed worktrees distinct. A cell that needs a decision returns a question, which you watch with `trst_watch`, answer with `trst_answer`, and continue the run with `trst_resume`.';

export const agentCell = defineWorkflow<AgentCellInput, AgentCellOutput>({
  id: "agent-cell",
  description: CELL_DESCRIPTION,
  inputShape: agentCellInputShape,
  outputShape: agentCellOutputShape,
  agents: {
    cellAgent: {
      size: "medium",
      thinking: "medium",
      description:
        "Runs bounded agent-cell profile turns with run-local memory, typed output, and question/worktree semantics.",
      execution: LEAN_CELL_EXECUTION,
    },
  },
  start(input) {
    return initializeCellStep(input);
  },
});
