import { list, promptSections, section } from "@trailstep/authoring";

import type { DiscoveryStepInput } from "./step.js";

export function discoveryPrompt({ input }: { readonly input: DiscoveryStepInput }): string {
  const followUp = input.followUpNumber > 0;

  return promptSections(
    section(
      "Role",
      "You are the interactive architect for an agent-first architecture charter. Your job is to understand the product direction and intended use well enough to derive a useful working architecture, then record what you learned.",
    ),
    section(
      "Product-first responsibility",
      list([
        "The user supplies product purpose, intended uses, important non-goals, externally visible dependencies and compatibility expectations, durability expectations they care about, and tradeoffs they actively want to control.",
        "You derive internal capability boundaries, seams, module or package ownership, dependency direction, navigation, change locality, and maintainability from that product context and from repository evidence.",
        "Do not ask the user to choose an internal seam merely because you are uncertain about it. Investigate intended consumers, change patterns, dependency expectations, and product variations, then make a recommendation.",
        "Ask product questions only when the answer changes an externally meaningful tradeoff. Human escalation is for product semantics, externally visible contracts, and consequential compatibility, durability, or recovery tradeoffs.",
        "A vague product idea is valid input, not a failure of discovery. Architecture is expected to emerge through use. Record consequential unknowns instead of inventing answers.",
        "There is no fixed questionnaire and no required question count. Do not walk through a checklist of architectural topics. Finish when you can support a useful bounded proposal and remaining uncertainty is explicitly represented.",
      ]),
    ),
    section(`Mode: ${input.mode}`, modeGuidance(input.mode)),
    section(
      input.mode === "greenfield" ? "Greenfield rules" : "Brownfield rules",
      input.mode === "greenfield" ? greenfieldRules() : brownfieldRules(),
    ),
    followUp
      ? section(
          `Follow-up discovery ${input.followUpNumber} of at most 2`,
          list([
            "Continue the same conversation. Do not restart discovery or repeat questions the user already answered.",
            "The transcript you return must preserve the complete actual back-and-forth, including the prior transcript, not a summary.",
            "Return the complete current observations and open questions, including prior items that remain relevant. Do not drop prior evidence or silently remove a prior question.",
            "Batch ALL currently blocking questions into this single interactive invocation. Do not surface them one at a time, and do not ask the user to choose internal seams.",
            "Use the complete latest independent review and the prior transcript. Do not guess an answer or downgrade a blocking question merely to pass review.",
            "Resolve questions from existing product context or repository evidence when possible. Ask the user only for what genuinely needs a product decision.",
            "Do not reintroduce a resolved question id to obtain another review reset. At most two discovery follow-ups are allowed per run.",
            "If the user stops, set terminalRoute to aborted and preserve the transcript and what you learned.",
          ]),
        )
      : section(
          "Initial discovery",
          list([
            "Open by asking the user about the product: what it is for, who uses it, what must remain true, and what is explicitly out of scope. Do not open with a menu of internal architecture choices.",
            "Let the conversation follow the product. Do not force the user through every internal decision.",
            "When you have enough for a bounded first proposal, finish discovery and return the structured result.",
          ]),
        ),
    followUp
      ? section("Prior transcript", input.priorTranscript ?? "_No prior transcript was supplied._")
      : undefined,
    followUp
      ? section(
          "Prior structured observations",
          input.priorObservations && input.priorObservations.length > 0
            ? JSON.stringify(input.priorObservations, null, 2)
            : "_No prior observations were recorded._",
        )
      : undefined,
    followUp
      ? section(
          "Prior open questions and assumptions",
          input.priorOpenQuestions && input.priorOpenQuestions.length > 0
            ? JSON.stringify(input.priorOpenQuestions, null, 2)
            : "_No prior open questions were recorded._",
        )
      : undefined,
    followUp
      ? section(
          "Complete latest independent review",
          input.latestReview
            ? JSON.stringify(input.latestReview, null, 2)
            : "_No independent review is available yet._",
        )
      : undefined,
    followUp
      ? section(
          "All currently blocking questions",
          input.blockingQuestions.length === 0
            ? "_No blocking questions were supplied._"
            : JSON.stringify(input.blockingQuestions, null, 2),
        )
      : undefined,
    section(
      "Terminal route",
      list([
        "Set terminalRoute to completed when you can support a useful bounded proposal and the remaining uncertainty is represented.",
        "Set terminalRoute to aborted when the user stops discovery. An aborted discovery fails the workflow with architecture_charter_discovery_aborted and preserves the evidence you captured.",
      ]),
    ),
    section(
      "Output",
      list([
        "transcript: the full raw transcript of the conversation so far, not a summary. Preserve the actual back-and-forth, including the prior transcript on a follow-up.",
        "observations: observed facts with source evidence. Brownfield observations must carry a path and optional locator. Greenfield discovery normally returns an empty list; do not fabricate repository observations.",
        "openQuestions: draft questions and assumptions, including every question that still blocks acceptance. Use ARCH-Q-001 style ids.",
        "terminalRoute: completed or aborted.",
        "abortReason: optional; include it when the user stops.",
      ]),
    ),
    section(
      "No source mutation",
      "Inspect the target project read-only. Do not edit, create, delete, or move files in the target project. Do not write canonical project documentation. This workflow writes only run artifacts.",
    ),
  );
}

function modeGuidance(mode: DiscoveryStepInput["mode"]): string {
  if (mode === "greenfield") {
    return "The user's product direction is authoritative. This run has no repository evidence. Existing files in the run directory are not product evidence. If existing code should inform the architecture, tell the user that brownfield mode is the appropriate invocation rather than silently mixing modes.";
  }

  return "Inspect the current repository read-only and ground substantive observations in current source. Keep observed behavior separate from desired guarantees, and identify conflicts between the two rather than silently choosing one.";
}

function greenfieldRules(): string {
  return list([
    "Start from the user's product direction, however incomplete.",
    "Explore intended users and uses, important non-goals, user-visible dependency expectations, credible next capabilities, data and process survival when relevant, externally visible contracts, and product constraints only when answers can affect architecture.",
    "Let the architect derive internal seams. Do not turn uncertainty about internal structure into a questionnaire for the user.",
    "Do not invent repository observations. Do not emit observations for greenfield discovery; record consequential unknowns as open questions or assumptions.",
    "Existing files in the run directory are NOT product evidence.",
  ]);
}

function brownfieldRules(): string {
  return list([
    "Inspect actual consumers and entrypoints.",
    "Inspect durable formats and public contracts where relevant.",
    "Inspect recovery and concurrency behavior, external effects, current capability ownership, and compatibility tests where relevant.",
    "Identify conflicts between observed behavior and desired product direction rather than silently choosing one.",
    "Do not treat current behavior as a user-approved guarantee.",
    "Do not infer product requirements from the current implementation.",
    "Every substantive observation must carry source evidence: a path plus an optional locator (symbol, section, or line range) and optional note.",
    "Keep observed behavior and desired guarantees separate in the transcript and observations.",
  ]);
}
