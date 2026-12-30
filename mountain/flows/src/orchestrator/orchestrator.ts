import { defineWorkflow } from "@trailstep/authoring";
import {
  type OrchestratorInput,
  type OrchestratorOutput,
  orchestratorInputShape,
  orchestratorOutputShape,
} from "./schema.js";
import { loadCharterStep } from "./steps.js";

export type { OrchestratorInput, OrchestratorOutput } from "./schema.js";

const ORCHESTRATOR_DESCRIPTION =
  "Runs the S0 durable conductor loop that owns intent, sequencing and review outcomes without implementing or reviewing code itself. Input: required `request` (the owner's full request/conversation, not a summary), optional `context`, and optional positive-integer `maxActions` (default 16) capping durable conductor actions. The project's accepted `.mountain/` architecture is resolved once at run start through the shared architecture context reader and fails closed with `architecture_context_missing` when missing (run `@mountain/flows#architectureCharter` first); the rendered charter is normative in the conductor prompt, forwarded verbatim to every dispatched cell, and persisted so resume/replay never re-reads `.mountain/`. After the architecture resolves, `load-charter` resolves the optional project verification contract from `.mountain/verification.json` (falling back to root `package.json` scripts and failing closed on a malformed or unsupported contract with `verification_contract_invalid`/`verification_contract_unsupported_version`), renders `## Project verification contract` into the conductor prompt, forwards it as `verification` to every dispatched cell, and persists both contract and rendered section so resume/replay never re-reads `.mountain/`; an architecture failure always wins over a verification-contract failure. Architecture is `load-charter` -> `decide` -> `dispatch` (one or more `agentCell` profile tasks fanned out with `parallel`/`all-settled`, deterministic unique branchIds and worktree paths/branches, results and failures fed back as bounded history) or `ask-human` (durable `owner-answer` wait answered with `trailstep answer`/`trst_answer` plus `continue`/`trst_resume`, distinct from cell `parent-answer` waits) -> `decide`, or `done` with typed completed/blocked output. Every implementation, review and validation goes through cells (planner -> plan-reviewer -> implementer -> reviewer -> validator profiles as appropriate); the conductor never edits files or reviews code itself, asks the owner only for genuinely direction-changing decisions, and finalizes honestly with done including action/dispatch counts. Exhausting `maxActions` fails fast with `orchestrator_action_budget_exhausted`. S0 does not auto-merge, commit or open PRs; managed worktree paths/branches and cell results are reported in history. Decision-only safety is workflow design and prompt, not an OS sandbox.";

/**
 * The orchestrator decision role is declared here; the dispatched `cellAgent`
 * role is declared by the `agentCell` workflow it invokes, so the role table
 * lists each role once.
 */
const orchestratorAgents = {
  orchestrator: {
    size: "large",
    thinking: "high",
    description:
      "Decides the next orchestration action from the owner request, charter, bounded history and remaining budget; never edits or reviews code itself.",
  },
} as const;

export const orchestrator = defineWorkflow<OrchestratorInput, OrchestratorOutput>({
  id: "orchestrator",
  description: ORCHESTRATOR_DESCRIPTION,
  inputShape: orchestratorInputShape,
  outputShape: orchestratorOutputShape,
  agents: orchestratorAgents,
  start(input) {
    return loadCharterStep(input);
  },
});
