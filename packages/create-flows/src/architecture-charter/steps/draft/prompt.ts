import { list, promptSections, section } from "@trailstep/authoring";

import type { DraftStepInput } from "../../shared/step-io.types.js";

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
    input.coverageCorrection
      ? promptSections(
          section(
            "Coverage reference correction required",
            list([
              "Your previous revision result was schema-valid but named a ruleRef or manifestGroup that the inventory does not contain. This is one bounded correction re-prompt; it does not consume a draft attempt and does not launch a discovery follow-up.",
              `Invalid ruleRefs: ${input.coverageCorrection.invalidRuleRefs.join(", ") || "none"}`,
              `Invalid manifestGroups: ${
                input.coverageCorrection.invalidManifestGroups.join(", ") || "none"
              }`,
              "Cite ids from the inventory rule table and group names from the manifest mirror, or remove the reference. Do not restate the rule; cite it.",
              "A second violation fails the run with architecture_charter_coverage_invalid.",
            ]),
          ),
          section("Diagnostics", list(input.coverageCorrection.diagnostics)),
          section(
            "Your previous invalid revision result",
            JSON.stringify(input.coverageCorrection.invalidRevision, null, 2),
          ),
        )
      : undefined,
    section(
      "Product intent and evidence",
      list([
        "Infer the product's purpose, the patterns the code is reaching for, and the intended future expansion from product context and repository evidence. Label every inference as an inference; do not present it as an approved product requirement.",
        "The agent owns internal seams and architecture decisions. Do not ask the human to choose a seam, folder layout, dependency direction, or implementation pattern.",
        "You may use inconsistent or poor code to infer the target architecture. Do not enumerate non-compliance, produce a rework list, or make charter decisions that merely ratify the current tree.",
        "Do not ratify current-state code as the target merely because it exists. The target is the intended architecture that follows from purpose, patterns, and future expansion.",
        "Only product direction, scope, non-goals, externally visible commitments, and consequential risk or compatibility tradeoffs are human questions.",
        "A general, evidence-backed statement that the current tree is not fully compliant is allowed; it must not become a list of offending areas or a per-area charter ruling.",
      ]),
    ),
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
    input.discoveryDecision === undefined
      ? undefined
      : section(
          "Interactive discovery decision",
          `Route: ${input.discoveryDecision.route}. Reason: ${input.discoveryDecision.reason}`,
        ),
    section("Discovery transcript", input.transcript),
    input.recon === undefined
      ? undefined
      : section(
          "Reconnaissance findings",
          "These are evidence-linked observations and candidate questions from the non-interactive evidence pass. Reuse their evidence; do not ask the human to re-answer an evidence question.",
        ),
    input.recon === undefined ? undefined : JSON.stringify(input.recon, null, 2),
    input.compiledResearch === undefined
      ? undefined
      : section(
          "Research ledger",
          promptSections(
            "Evidence-based resolutions are resolved and may be recorded as facts with their evidence. Inference-based resolutions are not facts: record them only as resolved when the human confirmed them in discovery (see confirmedInferences), otherwise keep the question open.",
            JSON.stringify(input.compiledResearch, null, 2),
          ),
        ),
    input.confirmedInferences && input.confirmedInferences.length > 0
      ? section(
          "Human confirmations of inference-based resolutions",
          "These are the human's confirm/correct decisions from the interactive session. Record the human's answer; keep the inference basis visible.",
        )
      : undefined,
    input.confirmedInferences && input.confirmedInferences.length > 0
      ? JSON.stringify(input.confirmedInferences, null, 2)
      : undefined,
    section(
      "Structured observations",
      input.observations.length === 0
        ? "_No observations were recorded._"
        : JSON.stringify(input.observations, null, 2),
    ),
    input.coverage && input.coverage.length > 0
      ? section(
          "Coverage ledger (source checklist, not a capability catalogue)",
          promptSections(
            "Use this deterministic ledger to ground the proposal. A covered cell's `ref` is the citation to reuse; an unchecked cell must stay visibly unchecked in the charter's limits, not be silently promoted.",
            input.inventory === undefined
              ? "_No inventory is available for this run._"
              : promptSections(
                  "Known rule ids and manifest groups are closed vocabularies. A decision may carry `ruleRefs` (rule ids) and a boundary may carry `manifestGroups` (manifest group names); ids that do not resolve fail the draft.",
                  `Rule ids: ${input.inventory.rules.map((rule) => rule.id).join(", ")}`,
                  `Manifest groups: ${input.inventory.manifest.ranks
                    .flatMap((rank) => rank.groups.map((group) => group.name))
                    .concat(input.inventory.manifest.unrankedGroups.map((group) => group.name))
                    .concat(input.inventory.manifest.ranks.flatMap((rank) => [...rank.docGroups]))
                    .filter((name, index, names) => names.indexOf(name) === index)
                    .sort()
                    .join(", ")}`,
                ),
            JSON.stringify(input.coverage, null, 2),
          ),
        )
      : undefined,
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
        "Include a Future expansion section on the charter: `futureExpansion.likelyChurn`, `futureExpansion.extensionPoints`, and `futureExpansion.expansionRisks`. Every item needs a claim and at least one evidence path. This is intended expansion, not a compliance or rework list.",
        "Do not force exactly five guarantees. If the product direction is too vague for a category, keep it short or explicitly unresolved instead of inventing content.",
        "The boundaries section must explain ownership and dependency/change implications useful to later agents. It must not become an exhaustive capability catalogue or a prescribed folder tree.",
        "Narrow exception: coverage references are required identifiers, not a capability catalogue. Name a boundary's `manifestGroups` and a decision's `ruleRefs` when they ground an obligation; that is the source checklist, not a prescribed folder tree.",
        "When a normative rule matters, cite its id (`G7`, `C-4`, `§8.1`) instead of restating its semantics. Telemetry numbers (file/edge/violation counts) belong in evidence, never in a guarantee or decision promise.",
        "Every normative claim has exactly one home. Compatibility, durability, recovery, concurrency, and replaceable-boundary claims belong in the decision record that owns them; guarantees, boundaries, variation axes, and future expansion cite `Related decisions: ARCH-00N` instead of restating the claim.",
        "Do not repeat the same paragraph, taxonomy, or list across sections. Before returning, scan for repeated long phrases across fields and collapse them to one home plus references.",
        "A guarantee that depends on a decision states the user-visible consequence, not the decision's rationale.",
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
        'A resolved inference-based question must carry `resolutionBasis: "inference"` only when the human confirmed or corrected it in `confirmedInferences`; otherwise it stays an open question, not a fact.',
        'An unresolved human-only question stays open with its `answerability: "human"` and `evidenceGap`; do not invent an answer to clear it.',
        "If a blocker can only be resolved with new user product input, set needsUserInput to true and name it in blockingQuestionIds. Do not fabricate a downgrade or invent an answer merely to pass review.",
        "Non-blocking questions and assumptions may remain after acceptance. Acceptance does not turn them into facts.",
      ]),
    ),
    section(
      "Revision routing contract",
      list([
        "Return ArchitectureRevisionResult with proposal, needsUserInput, and blockingQuestionIds. Each decision MAY carry optional ruleRefs; each boundary MAY carry optional manifestGroups. Both are optional so a greenfield or replayed proposal stays valid.",
        "Set needsUserInput to true only when a blocking question genuinely requires new user product input. Then blockingQuestionIds must be non-empty, and every id must exist in the proposal, be blocking, and be unresolved.",
        "Set needsUserInput to false when revision can continue without user input. Then blockingQuestionIds must be empty. Unresolved blocking questions may still be present: they go to independent review, which rejects them deterministically and routes back through this bounded revision path.",
        "The router never infers this edge from prose. Do not use needsUserInput to request an ordinary internal architecture choice.",
        "When a follow-up discovery result resolves a question, reflect that resolution in the proposal instead of asking the same question again.",
      ]),
    ),
    section(
      "No source mutation",
      "Do not edit, create, delete, or move files in the target project. Do not write canonical project documentation. An agent in this workflow produces run artifacts only; the repository copy of the accepted architecture is written by a deterministic step after the human checkpoint, never by you.",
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
