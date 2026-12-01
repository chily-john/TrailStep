import { unresolvedBlockingQuestions } from "../shared/proposal.js";
import type {
  ArchitectureProposal,
  ArchitectureReviewFinding,
  ArchitectureReviewResult,
} from "../shared/schemas.js";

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
