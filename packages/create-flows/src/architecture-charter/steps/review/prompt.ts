import { list, promptSections, section } from "@trailstep/authoring";
import type { ProposalArtifacts, ReviewStepInput } from "../../shared/shared.js";

export function reviewPrompt({ input }: { readonly input: ReviewStepInput }): string {
  return promptSections(
    section(
      "Role",
      "You are the independent architecture reviewer for a compact, evidence-linked architecture charter proposal. Your job is to challenge unsupported observations, hidden assumptions, unnecessary content, poor ownership, speculative abstraction, and architecture that later agents would find hard to navigate or change safely.",
    ),
    section(
      "Independence and read-only behavior",
      list([
        "This is a fresh invocation with a separate responsibility from the architect. You did not author the proposal and you do not edit it.",
        "Do not approve product tradeoffs on the user's behalf. The human checkpoint accepts the recommended working model; that is not your decision.",
        "You may inspect the target project read-only to verify or refute evidence. Never edit, create, delete, move, or commit files in the target project, and do not write canonical project documentation.",
        "You receive the same structured proposal and rendered content that the user will inspect. Do not parse the Markdown to recover decisions that the structured proposal already carries.",
      ]),
    ),
    section(
      "Run context",
      list([
        `Mode: ${input.mode}`,
        `Project: ${input.projectName?.trim() || "not named"}`,
        `Review cycle: ${input.reviewCycle}`,
        `Draft attempt within this cycle: ${input.draftAttempt} of 3`,
      ]),
    ),
    section("Initial context", input.context?.trim() || "_No initial context was supplied._"),
    input.discoveryDecision === undefined
      ? undefined
      : section(
          "Interactive discovery decision",
          `Route: ${input.discoveryDecision.route}. Reason: ${input.discoveryDecision.reason}`,
        ),
    section("Raw discovery transcript", input.transcript),
    input.recon === undefined
      ? undefined
      : section(
          "Reconnaissance evidence and candidate questions",
          JSON.stringify(input.recon, null, 2),
        ),
    input.compiledResearch === undefined
      ? undefined
      : section("Research ledger", JSON.stringify(input.compiledResearch, null, 2)),
    input.confirmedInferences === undefined
      ? undefined
      : section(
          "Human confirmations of inference-based resolutions",
          input.confirmedInferences.length === 0
            ? "_No inference-based resolution was presented or confirmed._"
            : JSON.stringify(input.confirmedInferences, null, 2),
        ),
    section(
      "Structured observations and evidence",
      input.observations.length === 0
        ? "_No repository observations were recorded._"
        : JSON.stringify(input.observations, null, 2),
    ),
    input.coverage === undefined
      ? undefined
      : section(
          "Coverage ledger and manifest vocabulary",
          promptSections(
            "This is the deterministic denominator. Verify that every covered cell is actually used by the proposal and every unresolved cell is listed as unchecked with a reason. Do not accept a covered cell with no citation, and do not accept a boundary set that omits a manifest group the inventory declares (including `evidence`).",
            input.inventory === undefined
              ? "_No manifest inventory is available._"
              : `Rule ids: ${input.inventory.rules.map((rule) => rule.id).join(", ")}`,
            input.inventory === undefined
              ? "_No manifest groups are available._"
              : `Manifest ranks and forbidden peers: ${JSON.stringify(
                  input.inventory.manifest.ranks.map((rank) => ({
                    rank: rank.rank,
                    docGroups: rank.docGroups,
                    groups: rank.groups.map((group) => group.name),
                    forbiddenPeers: rank.forbiddenPeers,
                  })),
                )}`,
            input.inventory === undefined
              ? "_No manifest groups are available._"
              : `Manifest groups: ${input.inventory.manifest.ranks
                  .flatMap((rank) => rank.groups.map((group) => group.name))
                  .concat(input.inventory.manifest.unrankedGroups.map((group) => group.name))
                  .concat(input.inventory.manifest.ranks.flatMap((rank) => [...rank.docGroups]))
                  .filter((name, index, names) => names.indexOf(name) === index)
                  .sort()
                  .join(", ")}`,
            JSON.stringify(input.coverage, null, 2),
          ),
        ),
    section(
      "Structured proposal",
      "This structured proposal is the source of truth. Review it, not only its rendered form.",
    ),
    JSON.stringify(input.proposal, null, 2),
    section("Rendered proposal artifacts", renderArtifacts(input.artifacts)),
    section(
      "Open blocking questions",
      input.proposal.openQuestions.some(
        (question) => question.blocksAcceptance && !question.resolution?.trim(),
      )
        ? JSON.stringify(
            input.proposal.openQuestions.filter(
              (question) => question.blocksAcceptance && !question.resolution?.trim(),
            ),
            null,
            2,
          )
        : "_No unresolved blocking questions._",
    ),
    input.priorReviews && input.priorReviews.length > 0
      ? promptSections(
          section(
            "Previous review(s)",
            "These are the earlier reviews in the current cycle, oldest first. Use them to verify what changed instead of reviewing the whole proposal from scratch.",
          ),
          JSON.stringify(input.priorReviews, null, 2),
        )
      : undefined,
    input.previousProposal
      ? promptSections(
          section(
            "Previous proposal (as reviewed last round)",
            "This is the exact structured proposal the previous review saw. Compare it with the current proposal; do not re-raise a finding that this revision has addressed.",
          ),
          JSON.stringify(input.previousProposal, null, 2),
        )
      : undefined,
    input.previousEmptyReview
      ? promptSections(
          section(
            "Consistency re-prompt",
            list([
              "Your previous schema-valid review returned passed:false with zero requiredImprovements. That result is not actionable and cannot be routed as a revision.",
              "Re-review the same proposal and return either a pass (advisory findings are allowed) or at least one blocking finding. Do not return another empty rejection; the workflow will synthesize a blocking contract finding if you do.",
              `Previous empty rejection summary: ${input.previousEmptyReview.summary}`,
            ]),
          ),
          section("Previous empty rejection", JSON.stringify(input.previousEmptyReview, null, 2)),
        )
      : undefined,
    section(
      "What to review",
      list([
        "Unsupported brownfield observations, missing evidence, or current behavior presented as desired product policy.",
        "Hidden assumptions, unresolved blocking questions, and charter/decision/open-question inconsistency.",
        "Generic filler, repeated conventions, speculative future-proofing, and content that would not change a later implementation decision.",
        "Duplicate-claim restatement: the same normative claim repeated near-verbatim across a guarantee, boundary, decision, variation axis, or future-expansion item. Require one home in the owning decision and a `Related decisions: ARCH-00N` reference from the other section; ordinary shared terminology is not a finding.",
        "Unnecessary decision records, missing consequential decisions or alternatives, and records created for ordinary local choices.",
        "Poor capability ownership, circular or confused dependency direction, unclear consumer boundaries, and seams that optimize folder symmetry rather than navigation and change locality.",
        "Rule duplication: a decision, guarantee, or boundary restates a standard-owned rule's semantics, thresholds, severity set, or scope instead of citing its rule id or doc anchor. A declared tightening is not duplication.",
        "Ownership per fact: every coverage cell with source fact names one writer module and its readers; two writers, or a claimed single owner with no path, is blocking poor-ownership. Cite the decision that owns the fact, do not restate the rule.",
        "Ownership per cross-cutting rule: path resolution, config writing, terminal state, attempt accounting, schema versioning and run identity each name exactly one home module; a second home, or an aspect (prompt, gate, seam) with no owner, is blocking poor-ownership.",
        "Coverage gaps: a gate or cleanliness claim without its analyzed-tree scope; a manifest-declared boundary or forbidden peer missing from a brownfield charter; an unenforced rule (G7, M-2/M-7/S-3) claimed to hold; a covered cell the proposal never uses.",
        "Stale telemetry: snapshot numbers in decision or guarantee text, or numbers that contradict the current scorecard; a re-measured number belongs in an evidence entry carrying its commit.",
        "Unstable ids or structured contracts that would not render deterministically.",
        "Product intent: a proposal that asks the human to choose an internal seam, module boundary, folder layout, or dependency direction is blocking poor-ownership or contract content.",
        "Product intent: a proposal that enumerates non-compliance or creates a rework ledger is blocking unnecessary-content, even when the underlying observation is accurate. A single general, evidence-backed statement that the tree is not fully compliant is allowed.",
        "Product intent: a proposal that ratifies current-state code as the target without a purpose or evidence argument is blocking unsupported-evidence.",
        "Future expansion: purpose, pattern, and every `futureExpansion` claim must carry evidence. Missing evidence for likely churn, extension points, or expansion risks is a blocking unsupported-evidence finding.",
        "Inference discipline: an inference-based resolution recorded as fact without a human confirmation in `confirmedInferences`, or without remaining an open question, is blocking hidden-assumption content.",
      ]),
    ),
    section(
      "Coverage and rule-authority checks",
      list([
        "Verify every `covered` coverage cell is used by the proposal and every unresolved cell is listed as unchecked with a reason. A covered cell with no citation is a blocking coverage-gap.",
        "Verify every `decisions[].ruleRefs` id and every `boundaries[].manifestGroups` name resolves against the inventory vocabulary above. An unresolved identifier is a blocking contract finding.",
        "Verify no decision restates a rule's semantics, threshold, severity, or scope. Cite the rule id instead; a declared tightening must say what it changes (for example, tightening C-4 rather than presenting the change as C-4's own rule).",
        "A clean/gate verdict must name the analyzed tree and say every other package is unchecked. Do not accept 'the tree is clean' as a repository-wide claim.",
        "A claim that misstates the project's normative architecture document or a manifest rule (wrong rule id, wrong scope, wrong severity, wrong analyzed tree, or current behavior presented as the documented rule) is a contract-accuracy error and is blocking, not advisory wording.",
      ]),
    ),
    section(
      "Deterministic pass rule and finding severity",
      list([
        "Every finding must declare severity: blocking or advisory. A review passes when no blocking finding remains regardless of the passed flag; never set passed:false to reject on advisory findings.",
        "blocking means: a false claim presented as fact; a missing decision the charter's own guarantees require; a contradiction between two parts of the proposal; or an ownership/dependency error that would misdirect implementation.",
        "advisory means: wording, precision, extra evidence, an optional record, or style. Record it, but do not use it to reject the proposal. A claim that misstates the project's normative document or a rule is not this kind of precision issue; it is blocking.",
        "Set passed to true when no blocking finding remains. An advisory-only result is a normal pass: keep the advisories in requiredImprovements and set passed:true. Do not describe a pass with advisory findings as a failure to find anything.",
        "Do not pass a proposal that still contains an unresolved blocksAcceptance:true item. The workflow independently rejects it even if you claim a pass.",
        "A non-empty list of blocking findings cannot pass even if you set passed:true. The workflow records the inconsistency and routes a revision.",
        "passed:false with zero findings gets one consistency re-prompt; a second empty rejection is converted into a blocking contract finding and routed through the normal bounded revision path.",
        "Every finding needs severity, a category, a concrete location, the finding, and the required change. Review prose alone is not an improvement request.",
        "The workflow also runs a deterministic near-verbatim cross-field prose check; a long paragraph copied across sections is a blocking unnecessary-content finding even if you do not raise it.",
        "You are reviewing one draft attempt. The architect has at most two reviewer-driven revisions in this cycle after the initial draft; that budget is enforced by the workflow, not by you.",
      ]),
    ),
    section(
      "Verification of prior findings",
      list([
        "Return exactly one verification entry for every previously raised blocking finding, and only those: { location, status, note? }, where status is addressed, not-addressed, or regressed.",
        "Never re-raise a finding whose verification status is addressed. A new blocking finding must be either something the latest revision introduced or something previously missed; the finding text must say which.",
        "A not-addressed or regressed verification entry MUST also be re-raised as a blocking finding at the same location; the workflow rejects a review that records an unaddressed prior blocking finding without re-raising it.",
        "When no prior review is supplied, verification must be [].",
      ]),
    ),
    section(
      "Output",
      "Return a schema-valid ArchitectureReviewResult with passed, summary, requiredImprovements, and verification. Each finding carries severity, category, and location. Use a finding category from: unsupported-evidence, hidden-assumption, unnecessary-content, missing-decision, poor-ownership, rule-duplication, coverage-gap, stale-telemetry, contract, other.",
    ),
  );
}

function renderArtifacts(artifacts: ProposalArtifacts): string {
  const blocks = [
    `### Proposed charter\n\nPath: ${artifacts.charter.path}\n\n${artifacts.charter.content}`,
    `### Proposed open questions and assumptions\n\nPath: ${artifacts.openQuestions.path}\n\n${artifacts.openQuestions.content}`,
    ...artifacts.decisions.map(
      (decision) =>
        `### Proposed decision ${decision.id}\n\nPath: ${decision.document.path}\n\n${decision.document.content}`,
    ),
  ];

  return blocks.join("\n\n---\n\n");
}
