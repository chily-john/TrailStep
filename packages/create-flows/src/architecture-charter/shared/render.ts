import { coverageKey, summarizeCoverage } from "./coverage.js";
import { sortDecisions, sortQuestions } from "./proposal.js";
import type {
  ArchitectureDecisionProposal,
  ArchitectureFutureExpansion,
  ArchitectureMode,
  ArchitectureObservation,
  ArchitectureProposal,
  ArchitectureReviewResult,
  CoverageCell,
  DraftOpenQuestion,
} from "./schemas.js";

export type ArtifactStatus = "proposed" | "accepted";

export interface AcceptanceProvenance extends Record<string, unknown> {
  readonly checkpointId: string;
  readonly notes?: string;
}

export interface RenderOptions extends Record<string, unknown> {
  readonly projectName?: string;
  readonly status?: ArtifactStatus;
  readonly acceptance?: AcceptanceProvenance;
}

export interface RenderedDecision extends Record<string, unknown> {
  readonly id: string;
  readonly content: string;
}

export interface RenderedProposal extends Record<string, unknown> {
  readonly charter: string;
  readonly openQuestions: string;
  readonly decisions: readonly RenderedDecision[];
}

export interface DiscoveryReportInput extends Record<string, unknown> {
  readonly mode: ArchitectureMode;
  readonly projectName?: string;
  readonly context?: string;
  readonly terminalRoute: "completed" | "aborted";
  readonly observations: readonly ArchitectureObservation[];
  readonly openQuestions: readonly DraftOpenQuestion[];
  readonly followUpNumber: number;
  readonly abortReason?: string;
  /** Additive: why an evidence-first run did or did not open an interactive session. */
  readonly sessionReason?: string;
  /** Additive: overrides the default discovery label for evidence-only runs. */
  readonly discoveryLabel?: string;
}

export function renderProposal(
  proposal: ArchitectureProposal,
  options: RenderOptions = {},
): RenderedProposal {
  return {
    charter: renderCharter(proposal, options),
    openQuestions: renderOpenQuestions(proposal, options),
    decisions: sortDecisions(proposal.decisions).map((decision) => ({
      id: decision.id,
      content: renderDecision(decision, options),
    })),
  };
}

export function renderCharter(proposal: ArchitectureProposal, options: RenderOptions = {}): string {
  const status = options.status ?? "proposed";
  const charter = proposal.charter;
  const title = options.projectName?.trim()
    ? `${options.projectName.trim()} — ${statusLabel(status)} Architecture Charter`
    : `${statusLabel(status)} Architecture Charter`;

  return [
    `# ${singleLine(title)}`,
    "",
    statusNote(status),
    ...acceptanceProvenance(options),
    "",
    "## Product purpose",
    "",
    paragraph(charter.purpose, "_Not yet established._"),
    "",
    "## Important non-goals",
    "",
    listOrFallback(charter.nonGoals, "_None declared._"),
    "",
    "## Critical product guarantees",
    "",
    listOrFallback(charter.guarantees, "_Not yet established._"),
    "",
    "## Named replaceable boundaries",
    "",
    renderBoundaries(proposal),
    "",
    "## Determinism and durability expectations",
    "",
    listOrFallback(charter.determinismAndDurability, "_Not yet established._"),
    "",
    "## Credible near-term axes of variation",
    "",
    listOrFallback(charter.variationAxes, "_None declared._"),
    "",
    ...(charter.futureExpansion === undefined
      ? []
      : ["## Future expansion", "", renderFutureExpansion(charter.futureExpansion), ""]),
    "## Related decision records",
    "",
    listOrFallback(charter.relatedDecisionIds, "_None._"),
    "",
  ].join("\n");
}

export function renderOpenQuestions(
  proposal: ArchitectureProposal,
  options: RenderOptions = {},
): string {
  const status = options.status ?? "proposed";
  const questions = sortQuestions(proposal.openQuestions);
  const body =
    questions.length === 0
      ? "_No open questions or assumptions were recorded._"
      : questions.map(renderQuestion).join("\n\n");

  return [
    `# ${statusLabel(status)} Open Questions and Assumptions`,
    "",
    status === "accepted"
      ? "> Status: accepted as an artifact. Open questions remain unresolved unless separately answered."
      : "> Status: proposed. A blocking question must be resolved before acceptance.",
    ...acceptanceProvenance(options),
    "",
    "## Questions and assumptions",
    "",
    body,
    "",
  ].join("\n");
}

export function renderDecision(
  decision: ArchitectureDecisionProposal,
  options: RenderOptions = {},
): string {
  const status = options.status ?? "proposed";
  return [
    `# ${decision.id}: ${singleLine(decision.title)}`,
    "",
    `> Status: ${status} decision record`,
    ...acceptanceProvenance(options),
    "",
    `- Origin: ${decision.origin}`,
    "",
    "## Decision",
    "",
    paragraph(decision.decision, "_Not yet established._"),
    "",
    "## Rationale",
    "",
    paragraph(decision.rationale, "_Not yet established._"),
    "",
    "## Rejected alternatives",
    "",
    renderRejectedAlternatives(decision.rejectedAlternatives),
    "",
    "## Implementation consequences",
    "",
    listOrFallback(decision.implementationConsequences, "_None recorded._"),
    "",
    "## Migration consequences",
    "",
    listOrFallback(decision.migrationConsequences, "_None recorded._"),
    "",
    "## Evidence",
    "",
    listOrFallback(decision.evidence, "_None recorded._"),
    "",
    "## Related guarantees",
    "",
    listOrFallback(decision.relatedGuarantees, "_None recorded._"),
    "",
    ...(decision.ruleRefs && decision.ruleRefs.length > 0
      ? ["## Rule references", "", listOrFallback(decision.ruleRefs, "_None recorded._"), ""]
      : []),
  ].join("\n");
}

export function renderDiscoveryReport(input: DiscoveryReportInput): string {
  const discoveryLabel =
    input.discoveryLabel ??
    (input.followUpNumber === 0
      ? "initial discovery"
      : `follow-up ${input.followUpNumber} of at most 2`);
  const observations =
    input.observations.length === 0
      ? input.mode === "greenfield"
        ? "_Greenfield discovery records no repository observations._"
        : "_No repository observations were recorded._"
      : input.observations.map(renderObservation).join("\n\n");
  const questions =
    input.openQuestions.length === 0
      ? "_None recorded._"
      : sortQuestions(input.openQuestions).map(renderQuestion).join("\n\n");

  return [
    "# Discovery Report",
    "",
    `- Mode: ${input.mode}`,
    `- Project: ${input.projectName?.trim() || "not named"}`,
    `- Discovery: ${discoveryLabel}`,
    `- Terminal route: ${input.terminalRoute}`,
    ...(input.sessionReason?.trim() ? [`- Session reason: ${input.sessionReason.trim()}`] : []),
    ...(input.abortReason?.trim() ? [`- Abort reason: ${input.abortReason.trim()}`] : []),
    "",
    "## Initial context",
    "",
    paragraph(input.context ?? "", "_No initial context was supplied._"),
    "",
    "## Observations",
    "",
    observations,
    "",
    "## Open questions and assumptions captured during discovery",
    "",
    "> The proposal's open-questions artifact is authoritative after drafting.",
    "",
    questions,
    "",
  ].join("\n");
}

export function renderTranscript(transcript: string): string {
  return transcript;
}

/**
 * The final review's advisory findings, verbatim. Acceptance does not apply
 * them, so publishing them is what keeps a terminal-round advisory from
 * evaporating. Blocking findings are never published here: they either blocked
 * acceptance or the human explicitly accepted them at the checkpoint.
 */
export function renderAdvisories(review: ArchitectureReviewResult | undefined): string {
  // Reviews persisted before severity existed have no `severity`; a finding
  // without one is treated as advisory, matching the checkpoint renderer.
  const advisories =
    review?.requiredImprovements.filter((finding) => finding.severity !== "blocking") ?? [];
  const body =
    advisories.length === 0
      ? "_No advisory findings were recorded by the final review._"
      : advisories
          .map((finding) =>
            [
              `### [${finding.category}] ${singleLine(finding.location)}`,
              "",
              `- Severity: advisory`,
              `- Finding: ${paragraph(finding.finding, "_Not recorded._")}`,
              `- Required change: ${paragraph(finding.requiredChange, "_Not recorded._")}`,
            ].join("\n"),
          )
          .join("\n\n");

  return [
    "# Review Advisories",
    "",
    "> Published limits, generated from the final review's structured findings. These findings are advisory: acceptance did not require them to be applied, and they are recorded here rather than silently dropped.",
    "",
    body,
    "",
  ].join("\n");
}

/**
 * The deterministic coverage ledger, one row per cell. Rendering is one
 * concern: the coverage matrix and the unchecked list live beside the other
 * run document renderers, not beside the model that builds them.
 */
export function renderCoverageMatrix(
  cells: readonly CoverageCell[],
  options: { readonly inventoryPath?: string } = {},
): string {
  const summary = summarizeCoverage(cells);
  const rows = cells.map((entry) => {
    const citation = entry.ref ? ` — \`${entry.ref}\`` : "";
    const reason = entry.reason ? ` (${entry.reason})` : "";
    return `| \`${entry.source}/${entry.subject}\` | ${entry.status}${reason}${citation} |`;
  });

  return [
    "# Source Coverage Matrix",
    "",
    "> Run artifact. It records which sources were read and which rule IDs own an obligation; it is not a capability index or a second home for rule semantics.",
    "",
    ...(options.inventoryPath ? [`- Inventory: ${options.inventoryPath}`] : []),
    `- Covered: ${summary.covered}`,
    `- Unchecked: ${summary.unchecked}`,
    `- Out of scope: ${summary.outOfScope}`,
    `- Total cells: ${summary.total}`,
    "",
    "| Cell | Status |",
    "| --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export function renderUnchecked(cells: readonly CoverageCell[]): string {
  const unchecked = cells
    .filter((entry) => entry.status === "unchecked")
    .sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));

  const body =
    unchecked.length === 0
      ? "_No unchecked cells were recorded._"
      : unchecked
          .map(
            (entry) =>
              `- \`${coverageKey(entry)}\` — ${entry.reason?.trim() || "no reason recorded"}`,
          )
          .join("\n");

  return [
    "# Unchecked Coverage",
    "",
    "> Accepted limits, generated from structured run state. Every cell below is explicitly not verified by this charter; it is not out of scope.",
    "",
    body,
    "",
  ].join("\n");
}

function renderFutureExpansion(expansion: ArchitectureFutureExpansion): string {
  return [
    "### Likely churn",
    "",
    renderFutureExpansionItems(expansion.likelyChurn),
    "",
    "### Clear extension points",
    "",
    renderFutureExpansionItems(expansion.extensionPoints),
    "",
    "### Expansion risks",
    "",
    renderFutureExpansionItems(expansion.expansionRisks),
  ].join("\n");
}

function renderFutureExpansionItems(items: ArchitectureFutureExpansion["likelyChurn"]): string {
  if (items.length === 0) {
    return "_None recorded._";
  }

  return items
    .map((item) =>
      [
        `- ${singleLine(item.claim)}`,
        ...item.evidence.map(
          (evidence) =>
            `  - Evidence: \`${evidence.path}\`${evidence.locator ? ` (${evidence.locator})` : ""}${
              evidence.note ? ` — ${singleLine(evidence.note)}` : ""
            }`,
        ),
      ].join("\n"),
    )
    .join("\n");
}

function renderBoundaries(proposal: ArchitectureProposal): string {
  const boundaries = proposal.charter.boundaries;
  if (boundaries.length === 0) {
    return "_Not yet established._";
  }

  return boundaries
    .map((boundary) =>
      [
        `### ${singleLine(boundary.name)}`,
        "",
        `- Ownership: ${paragraph(boundary.ownership, "_Not yet established._")}`,
        `- Dependency and change implications: ${paragraph(
          boundary.dependencyImplications,
          "_Not yet established._",
        )}`,
        `- Related decisions: ${boundary.relatedDecisionIds.join(", ") || "none"}`,
        ...(boundary.manifestGroups && boundary.manifestGroups.length > 0
          ? [`- Manifest groups: ${boundary.manifestGroups.join(", ")}`]
          : []),
      ].join("\n"),
    )
    .join("\n\n");
}

function renderRejectedAlternatives(
  alternatives: ArchitectureDecisionProposal["rejectedAlternatives"],
): string {
  if (alternatives.length === 0) {
    return "_None recorded._";
  }

  return alternatives
    .map((alternative) =>
      [
        `### ${singleLine(alternative.alternative)}`,
        "",
        paragraph(alternative.reason, "_None._"),
      ].join("\n"),
    )
    .join("\n\n");
}

function renderQuestion(question: DraftOpenQuestion): string {
  return [
    `### ${question.id} — ${singleLine(question.text)}`,
    "",
    `- Kind: ${question.kind}`,
    `- Blocking: ${question.blocksAcceptance ? "yes" : "no"}`,
    `- Consequence: ${paragraph(question.consequence, "_Not recorded._")}`,
    `- Related decisions: ${question.relatedDecisionIds.join(", ") || "none"}`,
    ...(question.answerability === undefined ? [] : [`- Answerability: ${question.answerability}`]),
    ...(question.evidenceGap?.trim()
      ? [`- Evidence gap: ${paragraph(question.evidenceGap, "_Not recorded._")}`]
      : []),
    ...(question.resolution?.trim()
      ? [`- Resolution: ${paragraph(question.resolution, "_None recorded._")}`]
      : []),
    ...(question.resolutionBasis === undefined
      ? []
      : [`- Resolution basis: ${question.resolutionBasis}`]),
    ...(question.evidenceRefs && question.evidenceRefs.length > 0
      ? [`- Evidence: ${question.evidenceRefs.join(", ")}`]
      : []),
  ].join("\n");
}

function renderObservation(observation: ArchitectureObservation, index: number): string {
  return [
    `### Observation ${index + 1}`,
    "",
    `- Claim: ${paragraph(observation.claim, "_Not recorded._")}`,
    ...(observation.consequence?.trim()
      ? [`- Consequence: ${paragraph(observation.consequence, "_Not recorded._")}`]
      : []),
    "- Evidence:",
    ...observation.evidence.map(
      (evidence) =>
        `  - \`${evidence.path}\`${evidence.locator ? ` (${evidence.locator})` : ""}${
          evidence.note ? ` — ${singleLine(evidence.note)}` : ""
        }`,
    ),
  ].join("\n");
}

function statusLabel(status: ArtifactStatus): string {
  return status === "accepted" ? "Accepted" : "Proposed";
}

function statusNote(status: ArtifactStatus): string {
  return status === "accepted"
    ? "> Status: accepted as the working architecture. Acceptance does not claim the human originated every decision, and open questions remain unresolved unless separately answered."
    : "> Status: proposed. This is a recommendation awaiting independent review and human acceptance.";
}

function acceptanceProvenance(options: RenderOptions): readonly string[] {
  if (options.status !== "accepted" || options.acceptance === undefined) {
    return [];
  }

  return [
    "",
    `> Acceptance: accepted at human checkpoint ${singleLine(options.acceptance.checkpointId)}.`,
    ...(options.acceptance.notes?.trim()
      ? [`> Acceptance notes (provenance only): ${singleLine(options.acceptance.notes)}`]
      : []),
  ];
}

function listOrFallback(items: readonly string[], fallback: string): string {
  return items.length === 0 ? fallback : bulletList(items);
}

function bulletList(items: readonly string[]): string {
  return items
    .map((item) => {
      const lines = item.split("\n");
      return lines.map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`)).join("\n");
    })
    .join("\n");
}

function paragraph(value: string, fallback: string): string {
  const trimmed = value.trim();
  return trimmed.length === 0 ? fallback : trimmed;
}

function singleLine(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length === 0 ? "Untitled" : normalized;
}
