import { list, promptSections, section } from "@trailstep/authoring";
import { observationGuidance } from "../../shared/agent-cell/agent-cell.js";
import { projectContractArchitectureAvailability } from "../../shared/project-context/project-context.js";
import {
  RETRO_OBSERVATION_CATEGORIES,
  RETRO_PROPOSAL_KINDS,
  type RetroPromptInput,
} from "./schema.js";

export function retroPrompt({ input }: { readonly input: RetroPromptInput }): string {
  const normalized = input.input;
  const scopeParts: string[] = [];
  if (normalized.scope !== undefined) {
    scopeParts.push(normalized.scope);
  }
  if (normalized.focus !== undefined) {
    scopeParts.push(`Focus: ${normalized.focus}`);
  }
  const queryParts = [`limit=${normalized.limit}`];
  if (normalized.since !== undefined) {
    queryParts.push(`since=${normalized.since}`);
  }
  if (normalized.workflowId !== undefined) {
    queryParts.push(`workflowId=${normalized.workflowId}`);
  }
  scopeParts.push(`Bounded evidence query: ${queryParts.join(", ")}.`);

  const architectureSection =
    input.contracts.sections.architecture ??
    section(
      "Project architecture context",
      `No project architecture context was available for this retro (availability: ${projectContractArchitectureAvailability(input.contracts)}). Proceed without assuming charter rulings and note the absence if it limits the analysis.`,
    );

  return promptSections(
    section(
      "Role",
      "You are the read-only retrospective analyst. Perform one bounded retrospective analysis pass over the recorded run evidence and the project-owned flow store, and return typed observations and proposals. You do not implement changes.",
    ),
    section(
      "Read-only guarantee",
      list([
        "Never modify, create, delete, move, or commit files in the project. Do not run commands that change project state or history.",
        "Never activate flows, edit project flows, merge, push, or open pull requests. Proposals are advisory typed output only; a caller decides what to do with them.",
        "Never auto-edit, auto-activate, commit, merge, or push from this workflow or its output.",
        "You may inspect project files read-only to ground observations and proposals in evidence.",
      ]),
    ),
    section("Retro scope", list(scopeParts)),
    section("Bounded run evidence digest", input.evidence.digest),
    section(
      "Project flow store generalization check",
      list([
        "Inspect the project-owned `.mountain/flows` store listing below. When the digest reports absence, state explicitly that there is no project flow store yet; absence is not a failure.",
        "When the store is present, identify generalizable flows or points that could be promoted into the reusable layers (`trailleap`/`mountain`) for other projects, citing the saved flow paths and evidence.",
        "Emit a `promotion` proposal for each generalization candidate with a suggested target/home (`trailleap` or `mountain`). Never write `.mountain/flows`, package files, or activation records.",
        input.projectFlows.digest,
      ]),
    ),
    architectureSection,
    input.contracts.sections.verification,
    input.contracts.sections.surface,
    section("Real-surface validation", observationGuidance("reviewer")),
    section(
      "Bounded observations and proposals policy",
      list([
        "Return at most 20 observations and at most 20 proposals; never exceed the schema limits.",
        "Observations describe what the evidence shows. Each observation requires `statement` (at most 500 characters), optional `category` (one of workflow, prompt, process, evidence, or generalization), and `evidenceRunIds` (at most 10 run ids, 200 characters each).",
        "Proposals recommend an action. Each proposal requires `kind`, `summary` (at most 500 characters), `rationale` (at most 1000 characters), `evidenceRunIds`, and optional `target` (at most 500 characters). Proposal kinds are workflow-refinement, prompt-refinement, open-issue, promotion, and process-change.",
        "Cite only run ids that appear in the bounded evidence digest; never invent run ids. When evidence coverage is partial or unknown, or the digest is empty or truncated, report that limitation explicitly in observations and the summary instead of guessing.",
        "Inspect real observable evidence rather than accepting summaries; flag any declared surface that was not observed or lacks recorded evidence, and emit prompt-refinement or workflow-refinement proposals for unobserved surfaces and observation gaps.",
        "Keep observations and proposals distinct: observations are grounded facts, proposals are bounded recommendations. Use `promotion` proposals only for generalizable flows or points from the project flow store.",
        "If you cannot assess the requested evidence or scope, return status `blocked` with a summary explaining why and empty or partial arrays instead of guessing.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured analysis object: `status` (`completed` or `blocked`), `summary` (bounded summary of what was analyzed and the overall result), `observations` (array, empty when none), `proposals` (array, empty when none), and optional bounded `artifacts`.",
        "Do not return `evidenceCoverage` or `projectFlowStore` metadata in the analysis; the workflow attaches deterministic evidence coverage and project flow store metadata itself.",
        `Observation categories: ${RETRO_OBSERVATION_CATEGORIES.join(", ")}. Proposal kinds: ${RETRO_PROPOSAL_KINDS.join(", ")}.`,
      ]),
    ),
  );
}
