import type {
  ArchitectureInferenceConfirmation,
  ArchitectureInventory,
  ArchitectureProposal,
  ArchitectureReviewFinding,
  ArchitectureReviewResult,
  CoverageCell,
} from "../../shared/shared.js";
import { coverageKey, unresolvedBlockingQuestions } from "../../shared/shared.js";
import {
  findRuleRestatements,
  findUncitedCoveredCells,
  findUnlistedCoverage,
  findUnownedFacts,
  findUnscopedGateClaims,
  hasZeroCoveredCells,
  validateCoverageReferences,
} from "../inventory/inventory.js";
import { synthesizeDuplicationFindings } from "./duplication.js";

export const MAX_DRAFTS_PER_REVIEW_CYCLE = 3;

export function synthesizeEmptyRejectionFinding(): ArchitectureReviewFinding {
  return {
    severity: "blocking",
    category: "contract",
    location: "requiredImprovements",
    finding:
      "The reviewer returned a schema-valid rejection with no required improvement twice; an empty rejection is not actionable and cannot be routed as a revision.",
    requiredChange:
      "Return concrete, actionable findings with severity, category, location, finding, and requiredChange, or pass the proposal when no blocking finding remains.",
  };
}

export interface NormalizedReview extends Record<string, unknown> {
  readonly review: ArchitectureReviewResult;
  readonly passed: boolean;
  readonly inconsistency: boolean;
}

export interface NormalizeReviewOptions {
  /**
   * Locations of the blocking findings across all earlier reviews in the
   * current review cycle.
   * When supplied, only verification entries naming one of those locations are
   * treated as disclosures about a previously raised blocking finding. When
   * omitted, every non-addressed verification entry is enforced defensively.
   */
  readonly priorBlockingLocations?: readonly string[];
  /**
   * Brownfield inventory and the merged coverage ledger. When supplied, the
   * deterministic coverage/authority checks synthesize blocking `contract`
   * and `coverage-gap` findings before routing. Omitting them keeps replay of
   * pre-coverage payloads (and greenfield runs) byte-compatible.
   */
  readonly inventory?: ArchitectureInventory;
  readonly coverage?: readonly CoverageCell[];
  /**
   * Human confirm/correct decisions on inference-based resolutions. When
   * present, an inference resolution recorded as fact without confirmation is
   * a deterministic hidden-assumption finding.
   */
  readonly confirmedInferences?: readonly ArchitectureInferenceConfirmation[];
}

/**
 * Applies the deterministic pass rule: a review passes iff no finding is
 * `blocking`, regardless of the reviewer's claimed `passed` flag. Advisory
 * findings are preserved and surfaced to the reviewer's consumer but never
 * block acceptance. The rule also adds an independent `blocking` contract
 * finding when the proposal still contains unresolved `blocksAcceptance: true`
 * items. Disclosure notes are carried into the review summary so the next
 * revision sees why the result was routed as rejected or accepted.
 *
 * A verification entry that records `not-addressed` or `regressed` for a
 * previously raised blocking finding must be mirrored by a current blocking
 * finding at the same location; otherwise a synthesized blocking contract
 * finding makes the unfixed finding unable to pass. This does not validate
 * that every prior blocking finding has a verification entry, and it cannot
 * detect a false `addressed`; that disclosure trust gap is bounded by the
 * human checkpoint.
 */
export function normalizeReviewResult(
  review: ArchitectureReviewResult,
  proposal: ArchitectureProposal,
  options?: NormalizeReviewOptions,
): NormalizedReview {
  const findings: ArchitectureReviewFinding[] = [...review.requiredImprovements];
  const blockingQuestions = unresolvedBlockingQuestions(proposal);
  const priorBlockingLocations = options?.priorBlockingLocations;
  const priorLocationSet =
    priorBlockingLocations === undefined ? undefined : new Set(priorBlockingLocations);
  let summary = review.summary;
  let inconsistency = false;

  const blockingFindings = findings.filter((finding) => finding.severity === "blocking");
  if (review.passed && blockingFindings.length > 0) {
    inconsistency = true;
    summary = `${summary}\n\nWorkflow consistency note: the reviewer claimed passed:true while reporting ${blockingFindings.length} blocking finding(s). A review with blocking findings cannot pass, so this review is routed as rejected.`;
  }

  for (const verification of review.verification) {
    if (verification.status === "addressed") {
      continue;
    }
    if (priorLocationSet !== undefined && !priorLocationSet.has(verification.location)) {
      continue;
    }
    const mirrored = findings.some(
      (finding) => finding.severity === "blocking" && finding.location === verification.location,
    );
    if (mirrored) {
      continue;
    }
    findings.push({
      severity: "blocking",
      category: "contract",
      location: verification.location,
      finding: `The reviewer recorded verification status ${verification.status} for the previously raised blocking finding at ${verification.location}, but no blocking finding re-raises it. An unfixed blocking finding cannot pass.`,
      requiredChange: `Re-raise the unresolved finding at ${verification.location} as a blocking finding, or verify it as addressed only after the revision actually fixes it.`,
    });
  }

  if (options?.inventory !== undefined) {
    findings.push(...synthesizeCoverageFindings(proposal, options.inventory, options.coverage));
  }

  findings.push(...synthesizeDuplicationFindings(proposal));

  if (options?.confirmedInferences !== undefined) {
    findings.push(...synthesizeInferenceFindings(proposal, options.confirmedInferences));
  }

  if (blockingQuestions.length > 0) {
    const blockingIds = blockingQuestions.map((question) => question.id);
    summary = `${summary}\n\nWorkflow blocking-question note: the proposal still contains unresolved blocking question(s) ${blockingIds.join(", ")}. The workflow independently rejects any proposal with an unresolved blocksAcceptance:true item even when the reviewer claims a pass.`;
    findings.push({
      severity: "blocking",
      category: "contract",
      location: "openQuestions",
      finding: `The proposal still contains unresolved blocking questions: ${blockingIds.join(", ")}.`,
      requiredChange:
        "Resolve every blocking question through product discovery, evidence, or a recorded resolution before review can pass.",
    });
  }

  const finalBlocking = findings.filter((finding) => finding.severity === "blocking");
  const normalizedPassed = finalBlocking.length === 0;

  if (!review.passed && normalizedPassed && findings.length > 0) {
    summary = `${summary}\n\nWorkflow advisory-only note: the reviewer claimed passed:false while reporting no blocking findings. The workflow treated advisory-only findings as a pass.`;
  }

  return {
    review: {
      passed: normalizedPassed,
      summary,
      requiredImprovements: findings,
      verification: review.verification,
    },
    passed: normalizedPassed,
    inconsistency,
  };
}

/**
 * Synthesizes the deterministic coverage/authority findings. These are the
 * denominator checks the reviewer cannot be trusted to run: every covered cell
 * must be used, every cell must be accounted for, rule references must
 * resolve, and rule semantics must not be restated. They count against the
 * same three-draft budget; there is no new escape hatch and no budget reset.
 */
/**
 * Inference-based resolutions are never facts until a human confirms or
 * corrects them. This check is deterministic because a reviewer may miss the
 * distinction; the prompt asks for the same judgment semantically.
 */
function synthesizeInferenceFindings(
  proposal: ArchitectureProposal,
  confirmedInferences: readonly ArchitectureInferenceConfirmation[],
): readonly ArchitectureReviewFinding[] {
  const findings: ArchitectureReviewFinding[] = [];
  for (const question of proposal.openQuestions) {
    if (question.resolutionBasis !== "inference" || !question.resolution?.trim()) {
      continue;
    }
    const confirmation = confirmedInferences.find((entry) => entry.questionId === question.id);
    if (confirmation !== undefined) {
      if (
        confirmation.status === "corrected" &&
        confirmation.resolution.trim() !== question.resolution.trim()
      ) {
        findings.push({
          severity: "blocking",
          category: "hidden-assumption",
          location: `openQuestions.${question.id}`,
          finding: `Question ${question.id} records an inference resolution that differs from the human's correction in discovery.`,
          requiredChange:
            "Record the human's corrected resolution, or keep the question open; do not silently keep the inferred answer.",
        });
      }
      continue;
    }
    findings.push({
      severity: "blocking",
      category: "hidden-assumption",
      location: `openQuestions.${question.id}`,
      finding: `Question ${question.id} records an inference-based resolution as fact without a human confirmation or correction in discovery.`,
      requiredChange:
        "Present the inference to the human and record their confirm/correct decision in confirmedInferences, or keep the question open instead of adopting the inference.",
    });
  }
  return findings;
}

function synthesizeCoverageFindings(
  proposal: ArchitectureProposal,
  inventory: ArchitectureInventory,
  coverage: readonly CoverageCell[] | undefined,
): readonly ArchitectureReviewFinding[] {
  const findings: ArchitectureReviewFinding[] = [];

  const references = validateCoverageReferences(proposal, inventory);
  for (const ref of references.invalidRuleRefs) {
    findings.push({
      severity: "blocking",
      category: "contract",
      location: `coverage.ruleRefs.${ref}`,
      finding: `Decision ruleRef "${ref}" does not resolve to a manifest or doc rule id.`,
      requiredChange:
        "Cite a rule id from the inventory rule table, or remove the reference; do not restate the rule.",
    });
  }
  for (const group of references.invalidManifestGroups) {
    findings.push({
      severity: "blocking",
      category: "contract",
      location: `coverage.manifestGroups.${group}`,
      finding: `Boundary manifestGroup "${group}" does not resolve to a manifest group or target group.`,
      requiredChange:
        "Name a group from the manifest mirror (including target groups such as evidence), or remove the reference.",
    });
  }

  for (const restatement of findRuleRestatements(proposal, inventory)) {
    findings.push({
      severity: "blocking",
      category: "rule-duplication",
      location: `decisions.${restatement.decisionId}`,
      finding: `Decision ${restatement.decisionId} reproduces the rule anchor "${restatement.anchor}" verbatim without citing ${restatement.ruleId}.`,
      requiredChange: `Replace the restated rule text with ruleRefs: ["${restatement.ruleId}"]; rule semantics stay in the doc/manifest.`,
    });
  }

  const uncited = findUncitedCoveredCells(proposal, coverage);
  if (uncited.length > 0) {
    const keys = uncited.map((cell) => coverageKey(cell)).join(", ");
    findings.push({
      severity: "blocking",
      category: "coverage-gap",
      location: "coverage.citations",
      finding: `Discovery marked these cells covered, but the proposal never cites them: ${keys}.`,
      requiredChange:
        "Use each covered source in the charter or evidence (or cite its rule id / manifest group), or mark the cell unchecked with a reason so it is published as a limit.",
    });
  }

  const unowned = findUnownedFacts(proposal, inventory, coverage);
  if (unowned.length > 0) {
    const keys = unowned.map((cell) => coverageKey(cell)).join(", ");
    findings.push({
      severity: "blocking",
      category: "poor-ownership",
      location: "coverage.facts",
      finding: `These covered fact/rule-home cells are not assigned to any decision: ${keys}.`,
      requiredChange:
        "Name each fact or rule home in the decision that owns it (prose, id, or an aspect with relatedDecisionIds), or mark the cell unchecked with a reason.",
    });
  }

  const unlisted = findUnlistedCoverage(coverage);
  if (unlisted.length > 0) {
    const keys = unlisted.map((cell) => coverageKey(cell)).join(", ");
    findings.push({
      severity: "blocking",
      category: "coverage-gap",
      location: "coverage.ledger",
      finding: `Inventory cells are neither covered nor listed as unchecked by discovery: ${keys}.`,
      requiredChange:
        "Return an explicit coverage entry for every inventory cell: covered with a citation, or unchecked with a reason for unchecked.md.",
    });
  }

  if (hasZeroCoveredCells(inventory, coverage)) {
    findings.push({
      severity: "blocking",
      category: "coverage-gap",
      location: "coverage.ledger",
      finding:
        "The brownfield proposal covers no repository source at all; a charter with an empty ledger cannot pass.",
      requiredChange:
        "Cover the sources the charter relies on with evidence citations, or replace the brownfield claim with recorded product questions; do not pass an empty ledger.",
    });
  }

  const analyzedScope =
    inventory.analyzedRoots.length > 0
      ? inventory.analyzedRoots.map((root) => `\`${root}\``).join(", ")
      : "the analyzed roots";
  for (const claim of findUnscopedGateClaims(proposal, inventory)) {
    findings.push({
      severity: "blocking",
      category: "coverage-gap",
      location: claim.location,
      finding: `A gate/cleanliness claim has no analyzed-tree scope: ${claim.text}`,
      requiredChange: `State the analyzed tree (${analyzedScope}) and that every other package is unchecked; cite the inventory's analyzedRoots instead of implying whole-repository coverage.`,
    });
  }

  return findings;
}
