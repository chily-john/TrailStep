import { defineWorkflow } from "@trailstep/authoring";
import {
  type ImplementationLoopInput,
  type ImplementationLoopOutput,
  implementationLoopInput,
  implementationLoopOutput,
} from "./schema.js";
import { prepareLoopStep } from "./steps.js";

export type {
  ImplementationLoopInput,
  ImplementationLoopOutput,
  ImplementationLoopTier,
} from "./schema.js";

const IMPLEMENTATION_LOOP_DESCRIPTION =
  "Runs a bounded implementation loop with no managed worktree and no auto-commit, merge, or pull request. Input `{ request (required non-empty), context?, verificationTier? (focused|gate|preflight, default gate), maxFixAttempts? (integer 0-5, default 2) }`. A deterministic prepare step loads optional `.mountain/` architecture/verification/surface context and persists resolved contracts plus prompt sections in globalState so replay never re-reads `.mountain/`. The planner produces a concrete plan, the reviewer critiques it (blocking findings route back to plan once, then block honestly), the editing loopImplementer implements it, deterministic validation reuses the shared validation plan/execution helpers with runner-provenance checks and persists each round's result, the read-only reviewer inspects changed files and validation evidence, and blocking validation or review failures route to a bounded fix implementer until maxFixAttempts is exhausted. A deterministic `done` step returns typed bounded `{ status, summary, findings, checks, changedFiles }`; checks are runner-provenance from deterministic validation, findings aggregate blocking/advisory evidence, and an exhausted or unfixable validation/review failure finishes blocked honestly.";

export const implementationLoop = defineWorkflow<ImplementationLoopInput, ImplementationLoopOutput>(
  {
    id: "implementation-loop",
    description: IMPLEMENTATION_LOOP_DESCRIPTION,
    inputShape: implementationLoopInput,
    outputShape: implementationLoopOutput,
    agents: {
      planner: {
        size: "large",
        thinking: "high",
        description:
          "Read-only implementation planner that turns the request and optional project context into a concrete plan.",
      },
      reviewer: {
        size: "large",
        thinking: "high",
        description:
          "Read-only plan reviewer and implementation reviewer reporting generic blocking/advisory findings from recorded evidence.",
      },
      loopImplementer: {
        size: "medium",
        thinking: "medium",
        description:
          "Bounded implementation-loop editor that implements the approved plan and focused fix attempts in the configured project cwd without managed worktrees, commits, merges, or pull requests.",
      },
    },
    start(input) {
      return prepareLoopStep(input);
    },
  },
);
