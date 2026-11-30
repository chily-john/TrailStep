import { sortDecisions, sortQuestions } from "./proposal.js";
import type {
  ArchitectureDecisionProposal,
  ArchitectureMode,
  ArchitectureObservation,
  ArchitectureProposal,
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
  ].join("\n");
}

export function renderDiscoveryReport(input: DiscoveryReportInput): string {
  const discoveryLabel =
    input.followUpNumber === 0
      ? "initial discovery"
      : `follow-up ${input.followUpNumber} of at most 2`;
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
    ...(question.resolution?.trim()
      ? [`- Resolution: ${paragraph(question.resolution, "_None recorded._")}`]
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
