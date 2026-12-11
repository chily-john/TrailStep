import { list, promptSections, section } from "@trailstep/authoring";

import type { ReconStepInput } from "../../shared/step-io.types.js";

export function reconPrompt({ input }: { readonly input: ReconStepInput }): string {
  const anchors = input.inventory.docAnchors;
  return promptSections(
    section(
      "Role",
      "You are the non-interactive reconnaissance architect for a brownfield architecture charter. You inspect the target repository read-only, record evidence-linked observations, classify candidate questions by whether the repository or the human can answer them, and describe the intended future expansion. You do not ask the user anything.",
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
      "What reconnaissance is for",
      list([
        "Ground the charter in what the product is for, the patterns the code is reaching for, and where expansion will be easy or expensive.",
        "You may observe inconsistent or poor code and use it to infer the target architecture. Do not enumerate non-compliance, do not create a rework ledger, and do not make charter decisions that merely ratify the current tree.",
        "Purpose, pattern, and future-expansion claims are inferences from evidence. Label them as inferences; never present them as approved product requirements.",
        "Internal seams and architecture decisions are agent-owned. Do not turn uncertainty about internal structure into a question for the human.",
      ]),
    ),
    section(
      "Required reconnaissance output",
      list([
        "observations: evidence-linked repository facts. Every observation needs at least one path and an optional locator or note. Keep observed behavior separate from desired guarantees.",
        'questions: candidate product questions. Every question is blocking or non-blocking and MUST declare answerability: "evidence" or "human".',
        'For answerability "human", add a short evidenceGap explaining why the repository cannot answer it (product direction, scope, externally visible commitment, risk appetite).',
        'For answerability "evidence", add evidenceRefs pointing at the repository locations that should answer it. Use ARCH-Q-001 style ids.',
        "futureExpansion: likelyChurn, extensionPoints, and expansionRisks. Each item needs a claim and at least one evidence path. This is intended expansion, not a compliance or rework list.",
        "coverage: return one entry for every ledger cell below, copying source and subject exactly. A covered cell MUST carry a ref; unresolved cells stay unchecked with a reason. When the ledger is complete, the workflow can skip the interactive session and go straight to drafting.",
      ]),
    ),
    section(
      "Answerability rule",
      list([
        "Ask the human only for product purpose, intended use, scope, non-goals, externally visible commitments, and consequential risk or compatibility tradeoffs.",
        "Do not ask the human to choose an internal seam, module boundary, folder layout, dependency direction, or implementation pattern.",
        "A question that the repository can answer is evidence-answerable even if answering it takes several files. Mark it evidence and cite the starting points.",
        "Do not infer product requirements from current behavior. Current behavior is evidence about the current tree, not a product decision.",
      ]),
    ),
    section(
      "Source coverage (required)",
      promptSections(
        "Every source below needs an explicit status. A source that exists but was not read is unchecked, never out-of-scope. A missing optional source is unchecked: source-unavailable.",
        "The inventory supplies the deterministic denominator. Return one coverage entry for every cell, copying source and subject exactly. A covered entry MUST carry a ref; the deterministic merge downgrades a covered cell with no ref to unchecked.",
        anchors.length === 0
          ? "Doc anchors: none are recorded in the inventory (source-unavailable); do not invent anchor names."
          : `Doc anchors: ${anchors.map((anchor) => `\`${anchor}\``).join(", ")}.`,
        `Rule ids: ${input.inventory.rules.map((rule) => rule.id).join(", ")}`,
        input.inventoryDocument === undefined
          ? "No inventory document path is supplied."
          : `Full inventory JSON: ${input.inventoryDocument.path}`,
        renderCells(input),
      ),
    ),
    section(
      "No source mutation",
      "Inspect the target project read-only. Do not edit, create, delete, move, or commit files in the target project, and do not write canonical project documentation.",
    ),
    section(
      "Output",
      list([
        "observations: repository facts with path evidence.",
        "questions: candidate questions with blocksAcceptance, answerability, and either evidenceGap (human) or evidenceRefs (evidence).",
        "futureExpansion: likelyChurn, extensionPoints, expansionRisks; every item evidence-linked.",
        "coverage: the complete ledger for the cells below.",
      ]),
    ),
  );
}

function renderCells(input: ReconStepInput): string {
  if (input.coverage.length === 0) {
    return "_The inventory step did not supply a cell list._";
  }
  return input.coverage
    .map(
      (cell) =>
        `- \`${cell.source}/${cell.subject}\` — ${cell.status}${cell.reason ? ` (${cell.reason})` : ""}`,
    )
    .join("\n");
}
