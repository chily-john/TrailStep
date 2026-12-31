import { defineWorkflow } from "@trailstep/authoring";
import { type RetroInput, type RetroOutput, retroInput, retroOutput } from "./schema.js";
import { prepareEvidenceStep } from "./steps.js";

export type { RetroInput, RetroOutput } from "./schema.js";

const RETRO_DESCRIPTION =
  "Runs one bounded, read-only retrospective pass over recent run evidence and the project-owned `.mountain/flows` store. Input is optional-only (an empty object is valid) with optional bounded `since`, `limit` (1-50, default 20), `workflowId`, `focus`, and `scope`; unknown fields are rejected. A deterministic prepare step reads a bounded run-evidence digest through the authoring evidence facade (never raw hot run files or unbounded scans), renders explicit truncation/coverage markers, inspects `.mountain/flows` when present while reporting absence explicitly as no project flow store yet, loads optional `.mountain/` architecture and verification context that degrades instead of failing, and persists the digest and coverage metadata in globalState so completed-step replay never re-reads live evidence. One typed analysis pass then returns bounded observations, bounded proposals (workflow-refinement, prompt-refinement, open-issue, promotion, process-change), and optional artifacts; deterministic finalization attaches evidence coverage and project flow store status. The workflow never edits project files, auto-activates flows, commits, merges, or pushes; proposals are advisory typed output only.";

export const retro = defineWorkflow<RetroInput, RetroOutput>({
  id: "retro",
  description: RETRO_DESCRIPTION,
  inputShape: retroInput,
  outputShape: retroOutput,
  agents: {
    reviewer: {
      size: "large",
      thinking: "high",
      description:
        "Analyses bounded run evidence and project-owned flows to propose typed retrospective observations and refinements.",
    },
  },
  start(input) {
    return prepareEvidenceStep(input);
  },
});
