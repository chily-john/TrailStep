import { jsonSchema } from "@trailstep/authoring";

import { REVIEW_PASS_THRESHOLD } from "../../../shared/shared.js";

interface MethodologyRatings extends Record<string, unknown> {
  readonly tdd: number;
  readonly verticalSlicing: number;
  readonly tracerBullet: number;
  readonly dependencies: number;
  readonly architecture: number;
}

/** One test the reviewer judged unable to fail, with the reason it cannot. */
export interface ReviewTestAuditFinding extends Record<string, unknown> {
  readonly file: string;
  readonly test: string;
  readonly reason: string;
}

/** One rule that already has a home and gained a second implementation. */
export interface ReviewDuplicateImplementation extends Record<string, unknown> {
  readonly rule: string;
  readonly existingHome: string;
  readonly newImplementation: string;
}

/**
 * The evidence a review must carry beyond a score: red/green observations, the
 * caller path, and the blocking findings that no score can outvote.
 */
export interface ReviewTestAudit extends Record<string, unknown> {
  readonly redToGreen: string;
  readonly callerUsability: string;
  readonly vacuousTests: readonly ReviewTestAuditFinding[];
  readonly duplicateImplementations: readonly ReviewDuplicateImplementation[];
}

export interface ReviewResult extends Record<string, unknown> {
  readonly score: number;
  readonly summary: string;
  readonly methodologyRatings: MethodologyRatings;
  readonly requiredImprovements: readonly string[];
  readonly testAudit: ReviewTestAudit;
}

const RATING_SCHEMA = { type: "integer", minimum: 1, maximum: 5 } as const;

const TEST_AUDIT_FINDING_SCHEMA = {
  type: "object",
  properties: {
    file: { type: "string", minLength: 1 },
    test: { type: "string", minLength: 1 },
    reason: { type: "string", minLength: 1 },
  },
  required: ["file", "test", "reason"],
  additionalProperties: false,
} as const;

const DUPLICATE_IMPLEMENTATION_SCHEMA = {
  type: "object",
  properties: {
    rule: { type: "string", minLength: 1 },
    existingHome: { type: "string", minLength: 1 },
    newImplementation: { type: "string", minLength: 1 },
  },
  required: ["rule", "existingHome", "newImplementation"],
  additionalProperties: false,
} as const;

const TEST_AUDIT_SCHEMA = {
  type: "object",
  properties: {
    redToGreen: { type: "string", minLength: 1 },
    callerUsability: { type: "string", minLength: 1 },
    vacuousTests: { type: "array", items: TEST_AUDIT_FINDING_SCHEMA },
    duplicateImplementations: { type: "array", items: DUPLICATE_IMPLEMENTATION_SCHEMA },
  },
  required: ["redToGreen", "callerUsability", "vacuousTests", "duplicateImplementations"],
  additionalProperties: false,
} as const;

export const reviewOutput = jsonSchema<ReviewResult>({
  type: "object",
  properties: {
    score: RATING_SCHEMA,
    summary: { type: "string" },
    methodologyRatings: {
      type: "object",
      properties: {
        tdd: RATING_SCHEMA,
        verticalSlicing: RATING_SCHEMA,
        tracerBullet: RATING_SCHEMA,
        dependencies: RATING_SCHEMA,
        architecture: RATING_SCHEMA,
      },
      required: ["tdd", "verticalSlicing", "tracerBullet", "dependencies", "architecture"],
      additionalProperties: false,
    },
    requiredImprovements: { type: "array", items: { type: "string" } },
    testAudit: TEST_AUDIT_SCHEMA,
  },
  required: ["score", "summary", "methodologyRatings", "requiredImprovements", "testAudit"],
  additionalProperties: false,
});

/**
 * A passing score is not enough: a review that cannot state its red/green
 * evidence and its caller path, or that recorded a vacuous test or a duplicated
 * rule, fails at any score.
 *
 * Callers also read reviews persisted by older runs, so a missing `testAudit`
 * is a failing review rather than a crash: the evidence contract is required on
 * new reviews, and an upgrade must not resurrect a review that carried none.
 */
function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function reviewPasses(review: ReviewResult): boolean {
  if (typeof review.score !== "number" || review.score < REVIEW_PASS_THRESHOLD) {
    return false;
  }
  const audit: unknown = review.testAudit;
  if (typeof audit !== "object" || audit === null || Array.isArray(audit)) {
    return false;
  }
  const record = audit as Record<string, unknown>;
  return (
    isNonBlankString(record.redToGreen) &&
    isNonBlankString(record.callerUsability) &&
    Array.isArray(record.vacuousTests) &&
    record.vacuousTests.length === 0 &&
    Array.isArray(record.duplicateImplementations) &&
    record.duplicateImplementations.length === 0
  );
}
