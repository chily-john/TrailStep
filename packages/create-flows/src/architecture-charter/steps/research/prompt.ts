import { list, promptSections, section } from "@trailstep/authoring";

import type { ResearchBranchInput } from "../../shared/step-io.types.js";

export function researchPrompt({ input }: { readonly input: ResearchBranchInput }): string {
  const anchors = input.inventory?.docAnchors ?? [];
  return promptSections(
    section(
      "Role",
      "You are one read-only evidence researcher for an architecture charter. You answer exactly one blocking question that reconnaissance judged answerable from the repository. You do not ask the user anything and you do not edit the target project.",
    ),
    section(
      "Question",
      list([
        `Question id: ${input.question.id}`,
        `Question: ${input.question.text}`,
        `Consequence if unanswered: ${input.question.consequence}`,
        `Known evidence references: ${(input.question.evidenceRefs ?? []).join(", ") || "none supplied"}`,
      ]),
    ),
    section(
      "Run context",
      list([
        "Mode: brownfield",
        `Project: ${input.projectName?.trim() || "not named"}`,
        `Product context: ${input.context?.trim() || "none supplied"}`,
      ]),
    ),
    section(
      "Reconnaissance evidence",
      input.recon.observations.length === 0
        ? "_No reconnaissance observations were supplied._"
        : JSON.stringify(input.recon.observations, null, 2),
    ),
    section(
      "Repository vocabulary",
      list([
        anchors.length === 0
          ? "Doc anchors: none recorded in the inventory; do not invent anchor names."
          : `Doc anchors: ${anchors.map((anchor) => `\`${anchor}\``).join(", ")}.`,
        input.inventory === undefined
          ? "No inventory is available; cite concrete repository paths instead of rule ids."
          : `Rule ids: ${input.inventory.rules.map((rule) => rule.id).join(", ")}`,
        input.inventoryDocument === undefined
          ? "No inventory document path is available."
          : `Full inventory JSON: ${input.inventoryDocument.path}`,
      ]),
    ),
    section(
      "Answer rules",
      list([
        "Inspect the target project read-only and resolve only this question. Do not broaden into a repository audit.",
        "Cite concrete evidence in `evidenceRefs`: source paths, symbols, manifest entries, doc anchors, or durable artifact names.",
        'Use `resolutionBasis: "evidence"` only when the repository states the answer directly and the proposed resolution follows from the cited evidence.',
        'Use `resolutionBasis: "inference"` when the cited evidence supports a reasonable inferred answer but does not state a product decision. Explain the inference in `rationale`; the workflow returns inference-based answers to the human for confirmation, so do not present them as approved fact.',
        "Do not ask the user, do not invent product requirements from current behavior, and do not enumerate non-compliance or produce a rework list.",
        'If the evidence cannot support an answer, still return the closest evidence-linked finding with `resolutionBasis: "inference"` and a clearly stated limitation in `rationale`; do not silently guess and do not leave the answer empty.',
      ]),
    ),
    section(
      "Output",
      list([
        "questionId: the question id above, unchanged.",
        "proposedResolution: one bounded answer that a draft can record.",
        "resolutionBasis: evidence or inference.",
        "evidenceRefs: at least one concrete repository citation.",
        "rationale: optional; required when the basis is inference, so the confirmation question is intelligible.",
      ]),
    ),
    section(
      "No source mutation",
      "Do not edit, create, delete, or move files in the target project. This step produces a run artifact and structured output only.",
    ),
  );
}
