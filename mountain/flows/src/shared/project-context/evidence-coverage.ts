/** Coverage of the bounded evidence read behind a review/retro output. */
export type EvidenceCoverageLevel = "complete" | "partial" | "unknown";

/** One bounded diagnostic from an evidence query. */
export interface EvidenceCoverageDiagnostic extends Record<string, unknown> {
  readonly code: string;
  readonly message?: string;
}

/**
 * Shared bounded evidence-coverage metadata carried by `projectReview` and
 * `retro` final outputs. This module is the single owner of the shape and its
 * JSON schema so the workflows never declare competing coverage types.
 */
export interface EvidenceCoverage extends Record<string, unknown> {
  /** Number of evidence entries included in the bounded query. */
  readonly entries: number;
  readonly truncated: boolean;
  readonly coverage: EvidenceCoverageLevel;
  readonly diagnostics?: readonly EvidenceCoverageDiagnostic[];
}

const MAX_EVIDENCE_COVERAGE_ENTRIES = 50;
const MAX_EVIDENCE_COVERAGE_DIAGNOSTICS = 16;
const EVIDENCE_COVERAGE_DIAGNOSTIC_CODE_MAX_LENGTH = 100;
const EVIDENCE_COVERAGE_DIAGNOSTIC_MESSAGE_MAX_LENGTH = 300;

/** Shared JSON-schema fragment for {@link EvidenceCoverage}. */
export const evidenceCoverageJsonSchema = {
  type: "object",
  properties: {
    entries: { type: "integer", minimum: 0, maximum: MAX_EVIDENCE_COVERAGE_ENTRIES },
    truncated: { type: "boolean" },
    coverage: { type: "string", enum: ["complete", "partial", "unknown"] },
    diagnostics: {
      type: "array",
      maxItems: MAX_EVIDENCE_COVERAGE_DIAGNOSTICS,
      items: {
        type: "object",
        properties: {
          code: {
            type: "string",
            minLength: 1,
            maxLength: EVIDENCE_COVERAGE_DIAGNOSTIC_CODE_MAX_LENGTH,
          },
          message: {
            type: "string",
            maxLength: EVIDENCE_COVERAGE_DIAGNOSTIC_MESSAGE_MAX_LENGTH,
          },
        },
        required: ["code"],
        additionalProperties: false,
      },
    },
  },
  required: ["entries", "truncated", "coverage"],
  additionalProperties: false,
} as const;

/**
 * Deterministic projection from the bounded run-evidence digest result to the
 * shared output coverage metadata. Production owns this mapping; the review and
 * retro analysis agents never invent coverage.
 */
export function evidenceCoverageFromDigest(digest: {
  readonly entries: readonly unknown[];
  readonly truncated: boolean;
  readonly coverage: EvidenceCoverageLevel;
  readonly diagnostics: readonly { readonly code: string; readonly message?: string }[];
}): EvidenceCoverage {
  const diagnostics = boundDiagnostics(digest.diagnostics);
  return {
    entries: Math.min(digest.entries.length, MAX_EVIDENCE_COVERAGE_ENTRIES),
    truncated: digest.truncated,
    coverage: digest.coverage,
    ...(diagnostics.length === 0 ? {} : { diagnostics }),
  };
}

function boundDiagnostics(
  diagnostics: readonly { readonly code: string; readonly message?: string }[],
): readonly EvidenceCoverageDiagnostic[] {
  return diagnostics.slice(0, MAX_EVIDENCE_COVERAGE_DIAGNOSTICS).map((diagnostic) => {
    const code = boundString(diagnostic.code, EVIDENCE_COVERAGE_DIAGNOSTIC_CODE_MAX_LENGTH);
    return {
      code: code.length === 0 ? "unknown" : code,
      ...(diagnostic.message === undefined
        ? {}
        : {
            message: boundString(
              diagnostic.message,
              EVIDENCE_COVERAGE_DIAGNOSTIC_MESSAGE_MAX_LENGTH,
            ),
          }),
    };
  });
}

function boundString(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}
