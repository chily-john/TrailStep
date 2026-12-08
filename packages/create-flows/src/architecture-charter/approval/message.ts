import { coverageKey, summarizeCoverage } from "../inventory/types.js";
import type {
  ArchitectureProposal,
  ArchitectureReviewResult,
  CoverageCell,
} from "../shared/schemas.js";
import type { ProposalArtifacts } from "../shared/state.js";

export interface CheckpointExhaustion extends Record<string, unknown> {
  readonly draftAttempt: number;
  readonly reviewCycle: number;
  readonly outstandingBlocking: number;
}

export interface CheckpointPresentationInput extends Record<string, unknown> {
  readonly proposal: ArchitectureProposal;
  readonly artifacts: ProposalArtifacts;
  readonly latestReview: ArchitectureReviewResult;
  readonly exhaustion?: CheckpointExhaustion;
  readonly emptyRevisions?: number;
  readonly coverage?: readonly CoverageCell[];
}

export function buildCheckpointMessage(input: CheckpointPresentationInput): string {
  const proposal = input.proposal;
  const blocking = proposal.openQuestions.filter(
    (question) => question.blocksAcceptance && !question.resolution?.trim(),
  );
  const nonBlocking = proposal.openQuestions.filter(
    (question) => !(question.blocksAcceptance && !question.resolution?.trim()),
  );
  const emptyRevisions = input.emptyRevisions ?? 0;

  const lines = [
    "Review the recommended working architecture before acceptance. Accepting accepts the complete recommended model; it does not claim you personally designed or evaluated every internal seam.",
    "",
    "## Product purpose",
    "",
    proposal.charter.purpose.trim() || "_Not yet established._",
    "",
    "## Major product-facing guarantees and tradeoffs",
    "",
    renderList(proposal.charter.guarantees),
    "",
    "## Recommended internal architecture",
    "",
    renderBoundaries(proposal),
    "",
    "## Open questions and assumptions",
    "",
    `Blocking: ${renderQuestionIds(blocking)}`,
    `Non-blocking: ${renderQuestionIds(nonBlocking)}`,
    "",
    "## Source coverage",
    "",
    renderCoverage(input.coverage),
    "",
    "## Reviewer findings",
    "",
    input.latestReview.summary.trim() || "_No reviewer summary._",
    "",
    `Advisory findings: ${advisoryCount(input.latestReview)}. Advisory findings never block acceptance, but they are published verbatim in \`advisories.md\`; they are not silently dropped.`,
    "",
    "Blocking findings are listed first.",
    "",
    renderReviewFindings(input.latestReview),
    "",
    "## Inspect the full artifacts",
    "",
    `Charter: ${input.artifacts.charter.path}`,
    `Open questions: ${input.artifacts.openQuestions.path}`,
    ...input.artifacts.decisions.map(
      (decision) => `Decision ${decision.id}: ${decision.document.path}`,
    ),
    "",
    "## How to answer",
    "",
    'Accept the complete recommended model: {"action":"accept"} or {"action":"accept","notes":"optional acceptance provenance"}',
    'Request a revision (non-empty notes required): {"action":"revise","notes":"what should change"}',
    'Abort the run: {"action":"abort"} or {"action":"abort","notes":"optional reason"}',
    "",
    "Acceptance notes are recorded as provenance only, not as revision instructions.",
    "",
    "Accepting also publishes the accepted set into the target project at `architecture/` (README index, charter, open questions, decisions) so later agents and workflows can read the accepted architecture without the run directory. Files there are generated: a later accepted run replaces them, and an `architecture/` directory this workflow did not create is never overwritten.",
  ];

  if (input.exhaustion !== undefined) {
    const { draftAttempt, reviewCycle, outstandingBlocking } = input.exhaustion;
    lines.push(
      "",
      `The draft budget was exhausted after ${draftAttempt} draft attempt(s) in review cycle ${reviewCycle} with ${outstandingBlocking} blocking finding(s) still outstanding; acceptance is the human's call.`,
    );
  }

  if (emptyRevisions > 0) {
    lines.push(
      "",
      `Notes are required to revise: this checkpoint was re-prompted ${emptyRevisions} time(s) because the previous revise answer had no notes. Two empty re-prompts are allowed; a third empty revision fails with architecture_charter_revision_notes_required.`,
    );
  }

  return lines.join("\n");
}

function renderList(items: readonly string[]): string {
  if (items.length === 0) {
    return "_Not yet established._";
  }
  return items.map((item) => `- ${item}`).join("\n");
}

function renderBoundaries(proposal: ArchitectureProposal): string {
  if (proposal.charter.boundaries.length === 0) {
    return "_Not yet established._";
  }
  return proposal.charter.boundaries
    .map(
      (boundary) =>
        `- ${boundary.name}: ${boundary.ownership} Dependency/change implication: ${boundary.dependencyImplications}${
          boundary.manifestGroups && boundary.manifestGroups.length > 0
            ? ` Manifest groups: ${boundary.manifestGroups.join(", ")}.`
            : ""
        }`,
    )
    .join("\n");
}

function renderCoverage(coverage: readonly CoverageCell[] | undefined): string {
  if (coverage === undefined) {
    return "_No repository coverage ledger for this run._";
  }

  const subjects = coverage.filter((cell) => cell.source !== "source");
  const summary = summarizeCoverage(subjects);
  const unchecked = subjects
    .filter((cell) => cell.status === "unchecked")
    .sort((left, right) => coverageKey(left).localeCompare(coverageKey(right)));
  const lines = [
    `Covered ${summary.covered}/${summary.total} (${summary.unchecked} unchecked, ${summary.outOfScope} out of scope). Source-level cells are counted separately in the coverage matrix.`,
    "",
  ];
  if (unchecked.length === 0) {
    lines.push("_No unchecked cells._");
  } else {
    lines.push("Unchecked cells (published in `unchecked.md`):", "");
    lines.push(
      ...unchecked.map(
        (cell) => `- \`${coverageKey(cell)}\` — ${cell.reason?.trim() || "no reason recorded"}`,
      ),
    );
  }
  return lines.join("\n");
}

function advisoryCount(review: ArchitectureReviewResult): number {
  return review.requiredImprovements.filter((finding) => finding.severity !== "blocking").length;
}

function renderQuestionIds(questions: readonly { readonly id: string }[]): string {
  return questions.length === 0 ? "none" : questions.map((question) => question.id).join(", ");
}

function renderReviewFindings(review: ArchitectureReviewResult): string {
  // Reviews persisted before severity existed have findings without a
  // `severity`; render every non-blocking finding under the advisory bucket so
  // a legacy finding never disappears from the checkpoint message.
  const findings = [
    ...review.requiredImprovements.filter((finding) => finding.severity === "blocking"),
    ...review.requiredImprovements.filter((finding) => finding.severity !== "blocking"),
  ];
  if (findings.length === 0) {
    return "_No reviewer findings._";
  }
  return findings
    .map((finding) => `- [${finding.category}] ${finding.location} — ${finding.requiredChange}`)
    .join("\n");
}
