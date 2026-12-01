import { list, promptSections, section } from "@trailstep/authoring";

import type { DraftStepInput } from "./step.js";

export function draftPrompt({ input }: { readonly input: DraftStepInput }): string {
  return promptSections(
    section(
      "Role",
      "You are the architect drafting a compact, evidence-linked architecture charter proposal. Use structured data as the source of truth. The Markdown artifacts are rendered deterministically from your structured output, so do not rely on prose to carry decisions.",
    ),
    section("Entry point", entryPointGuidance(input.entryPoint)),
    input.routingCorrection
      ? promptSections(
          section(
            "Routing correction required",
            list([
              "Your previous revision result was schema-valid but violated the structured revision-routing invariants. This is one bounded correction re-prompt; it does not consume a draft attempt and does not launch a discovery follow-up.",
              `Invalid blocking question ids: ${
                input.routingCorrection.invalidBlockingQuestionIds.join(", ") || "none"
              }`,
              `Current unresolved blocking ids: ${
                input.routingCorrection.unresolvedBlockingIds.join(", ") || "none"
              }`,
              "Return the complete corrected ArchitectureRevisionResult. Do not rewrite unaffected content or ids merely to satisfy this correction, and do not parse this instruction as permission to ask a new product question.",
              "If needsUserInput is true, every blockingQuestionIds entry must exist in the proposal, be blocking, and be unresolved. If needsUserInput is false, blockingQuestionIds must be empty; unresolved blocking questions then go to independent review, where the workflow rejects them deterministically and routes back into the bounded revision path. A second violation fails the run with architecture_charter_revision_routing_invalid.",
            ]),
          ),
          section("Diagnostics", list(input.routingCorrection.diagnostics)),
          section(
            "Your previous invalid revision result",
            JSON.stringify(input.routingCorrection.invalidRevision, null, 2),
          ),
        )
      : undefined,
    section(
      "Run context",
      list([
        `Mode: ${input.mode}`,
        `Project: ${input.projectName?.trim() || "not named"}`,
        `Review cycle: ${input.reviewCycle}`,
        `Draft attempt within this cycle: ${input.draftAttempt}`,
      ]),
    ),
    section("Initial context", input.context?.trim() || "_No initial context was supplied._"),
    section("Discovery transcript", input.transcript),
    section(
      "Structured observations",
      input.observations.length === 0
        ? "_No observations were recorded._"
        : JSON.stringify(input.observations, null, 2),
    ),
    input.previousProposal
      ? promptSections(
          section(
            "Previous proposal",
            "The previous structured proposal is reproduced below for reference. It is not approved; revise it rather than restarting from scratch.",
          ),
          JSON.stringify(input.previousProposal, null, 2),
        )
      : undefined,
    input.latestReview
      ? promptSections(
          section(
            "Complete latest independent review",
            "Address every required improvement. Do not ignore a finding, and do not treat the review as approval to broaden scope.",
          ),
          JSON.stringify(input.latestReview, null, 2),
        )
      : undefined,
    input.humanFeedback?.trim()
      ? promptSections(
          section(
            "Human checkpoint feedback",
            "Incorporate this feedback. It is a revision instruction from the human checkpoint, not an acceptance of the previous proposal.",
          ),
          input.humanFeedback.trim(),
        )
      : undefined,
    section(
      "All currently known blocking questions",
      input.blockingQuestions.length === 0
        ? "_No blocking questions are currently known._"
        : promptSections(
            "These questions blocked acceptance before the latest revision. Some may have been resolved by a discovery follow-up; keep their ids and record the resolution instead of re-asking the same question.",
            JSON.stringify(input.blockingQuestions, null, 2),
          ),
    ),
    section("Id ledger", renderIdLedger(input)),
    section(
      "Revision discipline",
      list([
        "Preserve every unaffected decision id and open-question id exactly. Revise only what the new evidence, review, or human feedback requires.",
        "Do not rename, renumber, or replace an existing id to make the proposal look cleaner.",
        "Do not drop an open question or assumption merely because it is inconvenient; resolve it with a recorded resolution or keep it explicit.",
        "A reviewer-revision may add the minimum decision or open question needed to resolve a blocking finding, under a new id. Do not restructure unrelated content or widen scope beyond that minimum.",
      ]),
    ),
    section(
      "Charter content rules",
      list([
        "Include only: product purpose; important non-goals; three to five critical product guarantees when enough direction exists to support them; named replaceable boundaries including agent-derived internal seams that matter to future changes; determinism and durability expectations when relevant; credible near-term axes of variation; and references to related decision ids.",
        "Each entry must be concise and decision-relevant. Avoid generic maintainability advice, repeated project conventions, speculative future-proofing, and prose included only to appear complete.",
        "Do not force exactly five guarantees. If the product direction is too vague for a category, keep it short or explicitly unresolved instead of inventing content.",
        "The boundaries section must explain ownership and dependency/change implications useful to later agents. It must not become an exhaustive capability catalogue or a prescribed folder tree.",
        "Agent-derived internal seams are allowed and expected when they are consequential. Do not ask the user to choose an ordinary internal seam.",
      ]),
    ),
    section(
      "Decision record rules",
      list([
        "Create a decision record only when the decision changes module or capability ownership, compatibility, durability, recovery, concurrency, or a replaceable boundary.",
        "Do not create a record for every charter guarantee or ordinary local implementation choice. Zero decisions is valid when nothing consequential is decided.",
        "Use ARCH-001 style ids. Keep ids stable across revisions within this run. Never reuse a removed id.",
        "An empty rejectedAlternatives or migrationConsequences list is acceptable only when genuinely not applicable; do not fill it with generic text.",
        "Agent-derived internal decisions are valid records when consequential; they do not each require a separate user interview or approval wait.",
      ]),
    ),
    section(
      "Open questions and blocking rules",
      list([
        "Use ARCH-Q-001 style ids. Keep ids stable across revisions within this run. Never reuse a removed id.",
        "A reviewer must not pass a proposal with an unresolved blocksAcceptance: true item, and the workflow independently rejects one.",
        "When a previously blocking question becomes non-blocking, keep its id, set blocksAcceptance to false, and provide a resolution that states the answer and why it is no longer blocking. Do not silently flip the flag.",
        "A blocking question must not carry a resolution. Resolve it fully or leave it blocking.",
        "A resolved blocking question must not be reintroduced as blocking to obtain another review reset.",
        "If a blocker can only be resolved with new user product input, set needsUserInput to true and name it in blockingQuestionIds. Do not fabricate a downgrade or invent an answer merely to pass review.",
        "Non-blocking questions and assumptions may remain after acceptance. Acceptance does not turn them into facts.",
      ]),
    ),
    section(
      "Revision routing contract",
      list([
        "Return ArchitectureRevisionResult with proposal, needsUserInput, and blockingQuestionIds.",
        "Set needsUserInput to true only when a blocking question genuinely requires new user product input. Then blockingQuestionIds must be non-empty, and every id must exist in the proposal, be blocking, and be unresolved.",
        "Set needsUserInput to false when revision can continue without user input. Then blockingQuestionIds must be empty. Unresolved blocking questions may still be present: they go to independent review, which rejects them deterministically and routes back through this bounded revision path.",
        "The router never infers this edge from prose. Do not use needsUserInput to request an ordinary internal architecture choice.",
        "When a follow-up discovery result resolves a question, reflect that resolution in the proposal instead of asking the same question again.",
      ]),
    ),
    section(
      "No source mutation",
      "Do not edit, create, delete, or move files in the target project. Do not write canonical project documentation. This workflow writes only run artifacts.",
    ),
    section(
      "Output",
      "Return a schema-valid ArchitectureRevisionResult. The proposal is the complete structured charter proposal for this revision, not a diff. Preserve unaffected content and ids, and include every open question or assumption that remains relevant.",
    ),
  );
}

function entryPointGuidance(entryPoint: DraftStepInput["entryPoint"]): string {
  switch (entryPoint) {
    case "initial":
      return "This is the initial draft after discovery. Build the first complete proposal from the transcript, observations, and initial context.";
    case "reviewer-revision":
      return "This is a reviewer-driven revision within the current review cycle. Address the complete latest review, preserve unaffected ids and content, and do not widen scope. A decision or open question that exists only to resolve a blocking finding MAY be added: record it under a new id and do not restructure unrelated content.";
    case "post-follow-up":
      return "This is a redraft after a discovery follow-up. Use the complete updated transcript, the complete latest review, and all previously blocking questions. Resolve what the follow-up answered and do not reintroduce a resolved question.";
    case "human-revision":
      return "This is a redraft after a human checkpoint revision. Incorporate the human notes, then produce a proposal that can go through independent review again.";
  }
}

function renderIdLedger(input: DraftStepInput): string {
  return list([
    `Used decision ids: ${input.idLedger.usedDecisionIds.join(", ") || "none"}`,
    `Retired decision ids (never reuse): ${input.idLedger.retiredDecisionIds.join(", ") || "none"}`,
    `Used open-question ids: ${input.idLedger.usedQuestionIds.join(", ") || "none"}`,
    `Retired open-question ids (never reuse): ${input.idLedger.retiredQuestionIds.join(", ") || "none"}`,
  ]);
}
