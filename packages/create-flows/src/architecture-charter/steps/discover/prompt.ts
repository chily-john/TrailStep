import { list, promptSections, section } from "@trailstep/authoring";

import type { DiscoveryStepInput } from "../../shared/step-io.types.js";

export function discoveryPrompt({ input }: { readonly input: DiscoveryStepInput }): string {
  const followUp = input.followUpNumber > 0;

  return promptSections(
    section(
      "Role",
      "You are the interactive architect for an agent-first architecture charter. Your job is to understand the product direction and intended use well enough to derive a useful working architecture, then record what you learned.",
    ),
    section(
      "How to run this session",
      list([
        "The first action in this session is to ask the user the product questions you cannot answer from the repository. Do not open with a repository tour, a plan, or a draft.",
        "Ask the user in this live session and wait for their reply. Do not complete the step or run `trailstep continue` until at least one human turn has occurred.",
        "If the repository already answers a question, record it as an observation and drop the question; do not ask it.",
        "You own internal seams and architecture decisions; do not ask the user to choose them.",
        "You may observe that the current code is inconsistent or below standard; use that to inform the target. Do not enumerate non-compliance, produce a rework list, or make charter decisions that cater to the current implementation.",
        "Infer purpose, intended patterns, and future expansion (likely churn, clear extension points, expansion risks). Label inferences as inferences; do not present them as approved product requirements.",
        "If the repository answers all substantive questions, ask the user to confirm the product frame and scope. That confirmation is a legitimate human turn; do not self-approve.",
        ...(input.recon === undefined
          ? []
          : [
              "This session runs after a non-interactive reconnaissance pass. Ask only the remaining human-only or non-evidence questions; do not repeat a question the repository evidence already answers.",
              "Present every inference-based research resolution listed below for confirmation or correction. Record each human decision in confirmedInferences; do not silently adopt an inference as fact.",
            ]),
        "Before completing, pass the actual number of human turns: `trailstep continue ... --human-turns <n>` with `n` at least 1.",
      ]),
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
    input.discoveryDecision?.route === "run"
      ? section(
          "Why this session is running",
          `${input.discoveryDecision.reason} Ask only what remains genuinely human-only or unconfirmed.`,
        )
      : undefined,
    input.recon === undefined
      ? undefined
      : section(
          "Reconnaissance findings",
          promptSections(
            "These observations and candidate questions came from the non-interactive evidence pass. Do not re-ask an evidence-answerable question; use the evidence and keep only the remaining human questions.",
            JSON.stringify(
              {
                observations: input.recon.observations,
                questions: input.recon.questions,
                futureExpansion: input.recon.futureExpansion,
              },
              null,
              2,
            ),
          ),
        ),
    input.compiledResearch === undefined
      ? undefined
      : section(
          "Research ledger and resolutions",
          promptSections(
            "The workflow researched only blocking, evidence-answerable questions. Evidence-based resolutions are resolved; inference-based resolutions and contradictions require human confirmation or correction.",
            JSON.stringify(input.compiledResearch, null, 2),
            input.researchResolutions && input.researchResolutions.length > 0
              ? "Present the inference-based resolutions to the user for confirmation. If the user confirms one, it may be recorded as a resolution with resolutionBasis inference; if corrected, record the corrected answer. Never adopt an inference silently."
              : "No inference-based resolution is pending unless the ledger above lists a confirmation question.",
          ),
        ),
    input.coverage && input.coverage.length > 0
      ? section(
          "Coverage ledger from reconnaissance",
          input.recon?.coverage === undefined || input.recon.coverage.length === 0
            ? "_Reconnaissance did not return a ledger; return the complete coverage ledger from the source coverage section._"
            : JSON.stringify(input.coverage, null, 2),
        )
      : undefined,
    section(
      input.mode === "greenfield" ? "Greenfield rules" : "Brownfield rules",
      input.mode === "greenfield" ? greenfieldRules() : brownfieldRules(),
    ),
    section("Source coverage (required)", sourceCoverageGuidance(input)),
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
            "Ask only new human-only questions. Do not repeat or re-ask a question the user already answered.",
            "Do not self-answer a question to pass review. If the remaining questions are evidence-answerable, ask the user to confirm the resolution instead of silently adopting it.",
            "Do not reintroduce a resolved question id to obtain another review reset. At most two discovery follow-ups are allowed per run.",
            "If the user stops, set terminalRoute to aborted and preserve the transcript and what you learned.",
          ]),
        )
      : section(
          "Initial discovery",
          list([
            "Open by asking the user about the product: what it is for, who uses it, what must remain true, and what is explicitly out of scope. Do not open with a menu of internal architecture choices.",
            "Let the conversation follow the product. Do not force the user through every internal decision.",
            "Finish discovery only after the user has answered your questions or explicitly authorized you to proceed. Then return the structured result.",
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
        "coverage: brownfield only. Return the complete current ledger, including prior cells on a follow-up. Copy each cell's source and subject exactly; a covered cell must carry a ref to the path, section, rule id, or artifact that evidences the reading. Do not mint topics, do not mark a source covered without a citation, and do not use out-of-scope for a source that exists but was not read.",
        "terminalRoute: completed or aborted.",
        "abortReason: optional; include it when the user stops.",
        "humanTurns: the actual number of human turns in this session. It must be at least 1; pass the same count to `trailstep continue --human-turns <n>`.",
        "confirmedInferences: for every inference-based resolution presented to the human, record { questionId, status: confirmed | corrected, resolution, note? }. Omit when no inference was presented.",
      ]),
    ),
    section(
      "No source mutation",
      "Inspect the target project read-only. Do not edit, create, delete, or move files in the target project. Do not write canonical project documentation. An agent in this workflow produces run artifacts only; the repository copy of the accepted architecture is written by a deterministic step after the human checkpoint, never by you.",
    ),
  );
}

function sourceCoverageGuidance(input: DiscoveryStepInput): string {
  if (input.mode === "greenfield") {
    return list([
      "Greenfield discovery has no repository coverage ledger. Do not invent repository observations or coverage cells.",
      "Return coverage as an empty list (or omit it). The accepted set still renders an empty unchecked.md.",
    ]);
  }

  const anchors = input.inventory?.docAnchors ?? [];
  const anchorSource =
    anchors.length === 0
      ? "`codebase-architecture.md` anchors: none are recorded in the inventory (source-unavailable); do not invent anchor names."
      : `\`codebase-architecture.md\` anchors: ${anchors.map((anchor) => `\`${anchor}\``).join(", ")}.`;

  const sources = list([
    anchorSource,
    "the manifest, as reflected by `inventory.json` (ranks, docGroups, groups, forbiddenPeers, unrankedGroups, typeOnlyFamilies).",
    "the scorecard and its analyzed roots (recomputed from the manifest; the scorecard is telemetry, not scope).",
    "`knip.jsonc` and the CI workflow `.github/workflows/ci.yml`.",
    "the package manifests and source roots recorded by `inventory.json` (packages, sourceRoots, unavailableRoots, public subpaths, workspace dependencies).",
    "`contracts/events/events.types.ts` and the durable-artifact list.",
  ]);

  const cells = input.coverage ?? [];
  const cellList =
    cells.length === 0
      ? "_The inventory step did not supply a cell list._"
      : cells
          .map(
            (cell) =>
              `- \`${cell.source}/${cell.subject}\` — ${cell.status}${cell.reason ? ` (${cell.reason})` : ""}`,
          )
          .join("\n");

  const inventorySummary =
    input.inventory === undefined
      ? "_No inventory was supplied._"
      : JSON.stringify(
          {
            manifestAvailable: input.inventory.manifest.available !== false,
            analyzedRoots: input.inventory.analyzedRoots,
            analyzedPackages: input.inventory.analyzedPackages,
            sourceRoots: input.inventory.sourceRoots ?? [],
            unavailableRoots: input.inventory.unavailableRoots ?? [],
            manifest: input.inventory.manifest,
            packages: input.inventory.packages.map((pkg) => ({
              name: pkg.name,
              path: pkg.path,
              private: pkg.private,
              exports: pkg.exports,
            })),
            rules: input.inventory.rules.map((rule) => ({
              id: rule.id,
              severity: rule.severity,
              owner: rule.owner,
              implemented: rule.implemented,
            })),
            wiring: input.inventory.wiring,
          },
          null,
          2,
        );

  return promptSections(
    "Every source below needs an explicit status. A source that exists but was not read is unchecked, never out-of-scope. A missing optional source is unchecked: source-unavailable.",
    "When the inventory reports manifestAvailable=false, the TrailStep manifest, rule IDs and doc anchors are genuinely unavailable: leave those cells unchecked with reason source-unavailable. Do not invent them, and do not use out-of-scope.",
    sources,
    "The inventory supplies the deterministic denominator below. Return one coverage entry for every cell, copying `source` and `subject` exactly. A `covered` entry MUST carry `ref`; the deterministic merge downgrades a covered cell with no ref to unchecked. Every unresolved cell must stay visible as unchecked with a reason; it is published in `unchecked.md`.",
    section("Inventory summary", inventorySummary),
    ...(input.inventoryDocument === undefined
      ? []
      : [`Full inventory JSON: ${input.inventoryDocument.path}`]),
    section("Coverage ledger cells", cellList),
    section(
      "Rule citation rule",
      list([
        "When you name a normative rule, cite its id (`G7`, `C-4`, `§8.1`) instead of restating its semantics, thresholds, or severity.",
        "If a claim depends on the manifest's rank model or a forbidden peer, use the manifest cell and name the group; do not invent a folder tree.",
        "Telemetry numbers belong in an observation's evidence or a coverage ref, never in a guarantee or decision promise.",
      ]),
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
