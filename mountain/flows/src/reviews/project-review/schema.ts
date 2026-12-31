import { jsonSchema } from "@trailstep/authoring";
import {
  type AgentCellFinding,
  agentCellFindingsJsonSchema,
} from "../../shared/agent-cell/agent-cell.js";
import {
  type EvidenceCoverage,
  evidenceCoverageJsonSchema,
  type OptionalContextAvailability,
  PROJECT_CONTEXT_LIMITS,
} from "../../shared/project-context/project-context.js";
import {
  PROJECT_FLOW_STORE_LIMITS,
  type ProjectFlowStoreAvailability,
  REVIEW_WORKFLOW_STATUSES,
  type ReviewWorkflowStatus,
} from "../reviews.js";

export const PROJECT_REVIEW_FAMILIES = [
  "security",
  "architecture",
  "docs",
  "bug-hunt",
  "red-team",
  "review-of-review",
  "generalization",
] as const;

export type ProjectReviewFamily = (typeof PROJECT_REVIEW_FAMILIES)[number];

export const PROJECT_REVIEW_LIMITS = {
  maxScopeLength: 4_000,
  maxPaths: 50,
  maxPathLength: 500,
  maxContextLength: 4_000,
  maxRunIds: 20,
  maxRunIdLength: 200,
  maxFindings: 20,
  minFindings: 1,
  maxSummaryLength: 2_000,
  maxEvidenceDigestLength: 12_000,
} as const;

const MAX_PERSISTED_SECTION_LENGTH = PROJECT_CONTEXT_LIMITS.maxTotalCharacters + 8_000;

const evidenceCoverageShape = jsonSchema<EvidenceCoverage>(evidenceCoverageJsonSchema);

export const PROJECT_REVIEW_FAILURE_CODES = {
  invalidInput: "project_review_invalid_input",
  stateMissing: "project_review_state_missing",
  stateInvalid: "project_review_state_invalid",
} as const;

export const PROJECT_REVIEW_STATE_KEYS = {
  prepared: "projectReview.prepared",
} as const;

export interface ProjectReviewInput extends Record<string, unknown> {
  readonly family: ProjectReviewFamily;
  readonly scope: string;
  readonly paths?: readonly string[];
  readonly context?: string;
  readonly runIds?: readonly string[];
  readonly maxFindings?: number;
}

export interface NormalizedProjectReviewInput extends Record<string, unknown> {
  readonly family: ProjectReviewFamily;
  readonly scope: string;
  readonly paths?: readonly string[];
  readonly context?: string;
  readonly runIds?: readonly string[];
  readonly maxFindings: number;
}

export const projectReviewInput = jsonSchema<ProjectReviewInput>({
  type: "object",
  properties: {
    family: {
      type: "string",
      enum: [...PROJECT_REVIEW_FAMILIES],
      description:
        "Review family: security, architecture, docs, bug-hunt, red-team, review-of-review, or generalization.",
    },
    scope: {
      type: "string",
      minLength: 1,
      maxLength: PROJECT_REVIEW_LIMITS.maxScopeLength,
      pattern: "\\S",
      description: "Required non-empty description of what the review covers.",
    },
    paths: {
      type: "array",
      maxItems: PROJECT_REVIEW_LIMITS.maxPaths,
      items: { type: "string", maxLength: PROJECT_REVIEW_LIMITS.maxPathLength },
      description: "Optional bounded list of project paths the review should focus on.",
    },
    context: {
      type: "string",
      maxLength: PROJECT_REVIEW_LIMITS.maxContextLength,
      description: "Optional bounded supporting context for the reviewer.",
    },
    runIds: {
      type: "array",
      maxItems: PROJECT_REVIEW_LIMITS.maxRunIds,
      items: { type: "string", maxLength: PROJECT_REVIEW_LIMITS.maxRunIdLength },
      description:
        "Optional bounded run ids for review-of-review; omitted means recent project-review and retro runs.",
    },
    maxFindings: {
      type: "integer",
      minimum: PROJECT_REVIEW_LIMITS.minFindings,
      maximum: PROJECT_REVIEW_LIMITS.maxFindings,
      default: PROJECT_REVIEW_LIMITS.maxFindings,
      description: "Optional maximum number of findings to return (1 through 20; default 20).",
    },
  },
  required: ["family", "scope"],
  additionalProperties: false,
});

export interface ProjectReviewAnalysis extends Record<string, unknown> {
  readonly status: ReviewWorkflowStatus;
  readonly summary: string;
  readonly findings: readonly AgentCellFinding[];
}

/** Typed bounded output of the single review analysis pass. */
export const projectReviewAnalysisShape = jsonSchema<ProjectReviewAnalysis>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...REVIEW_WORKFLOW_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: PROJECT_REVIEW_LIMITS.maxSummaryLength,
    },
    findings: agentCellFindingsJsonSchema,
  },
  required: ["status", "summary", "findings"],
  additionalProperties: false,
});

export interface ProjectReviewOutput extends Record<string, unknown> {
  readonly status: ReviewWorkflowStatus;
  readonly family: ProjectReviewFamily;
  readonly summary: string;
  readonly findings: readonly AgentCellFinding[];
  readonly evidenceCoverage?: EvidenceCoverage;
  readonly runIds?: readonly string[];
  readonly projectFlowStore?: ProjectFlowStoreAvailability;
}

/** Typed bounded final output; deterministic metadata comes from production. */
export const projectReviewOutput = jsonSchema<ProjectReviewOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...REVIEW_WORKFLOW_STATUSES] },
    family: { type: "string", enum: [...PROJECT_REVIEW_FAMILIES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: PROJECT_REVIEW_LIMITS.maxSummaryLength,
    },
    findings: agentCellFindingsJsonSchema,
    evidenceCoverage: evidenceCoverageJsonSchema,
    runIds: {
      type: "array",
      maxItems: PROJECT_REVIEW_LIMITS.maxRunIds,
      items: { type: "string", maxLength: PROJECT_REVIEW_LIMITS.maxRunIdLength },
    },
    projectFlowStore: { type: "string", enum: ["present", "absent"] },
  },
  required: ["status", "family", "summary", "findings"],
  additionalProperties: false,
});

/** Prepared, JSON-serializable prompt input persisted in `globalState`. */
export interface ProjectReviewPromptInput extends Record<string, unknown> {
  readonly input: NormalizedProjectReviewInput;
  readonly architectureAvailability: OptionalContextAvailability;
  readonly architectureSection?: string;
  readonly verificationAvailability: OptionalContextAvailability;
  readonly verificationSection: string;
  readonly evidenceDigest?: string;
  readonly evidenceCoverage?: EvidenceCoverage;
  readonly runIds?: readonly string[];
  readonly projectFlowsDigest?: string;
  readonly projectFlowStore?: ProjectFlowStoreAvailability;
}

export function normalizeProjectReviewInput(
  input: ProjectReviewInput,
): NormalizedProjectReviewInput {
  const scope = input.scope.trim();
  const paths = boundedStringList(
    input.paths,
    PROJECT_REVIEW_LIMITS.maxPaths,
    PROJECT_REVIEW_LIMITS.maxPathLength,
  );
  const context = boundedOptionalText(input.context, PROJECT_REVIEW_LIMITS.maxContextLength);
  const runIds = boundedStringList(
    input.runIds,
    PROJECT_REVIEW_LIMITS.maxRunIds,
    PROJECT_REVIEW_LIMITS.maxRunIdLength,
  );
  const rawMaxFindings = input.maxFindings ?? PROJECT_REVIEW_LIMITS.maxFindings;
  const maxFindings = Number.isFinite(rawMaxFindings)
    ? Math.min(
        PROJECT_REVIEW_LIMITS.maxFindings,
        Math.max(PROJECT_REVIEW_LIMITS.minFindings, Math.floor(rawMaxFindings)),
      )
    : PROJECT_REVIEW_LIMITS.maxFindings;
  return {
    family: input.family,
    scope,
    ...(paths === undefined ? {} : { paths }),
    ...(context === undefined ? {} : { context }),
    ...(runIds === undefined ? {} : { runIds }),
    maxFindings,
  };
}

function boundedStringList(
  values: readonly string[] | undefined,
  maxItems: number,
  maxLength: number,
): readonly string[] | undefined {
  if (values === undefined) {
    return undefined;
  }
  const bounded = values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .slice(0, maxItems)
    .map((value) => (value.length > maxLength ? value.slice(0, maxLength) : value));
  return bounded.length === 0 ? undefined : bounded;
}

function boundedOptionalText(value: string | undefined, maxLength: number): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

const OPTIONAL_CONTEXT_AVAILABILITIES: ReadonlySet<string> = new Set([
  "present",
  "absent",
  "degraded",
]);

const PREPARED_KEYS: ReadonlySet<string> = new Set([
  "input",
  "architectureAvailability",
  "architectureSection",
  "verificationAvailability",
  "verificationSection",
  "evidenceDigest",
  "evidenceCoverage",
  "runIds",
  "projectFlowsDigest",
  "projectFlowStore",
]);

const NORMALIZED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "family",
  "scope",
  "paths",
  "context",
  "runIds",
  "maxFindings",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function isNonEmptyBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isBoundedStringArray(value: unknown, maxItems: number, maxLength: number): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= maxItems &&
    value.every((item) => isNonEmptyBoundedString(item, maxLength))
  );
}

/**
 * Fail-closed validation of a persisted prepared review input read during
 * completed-step replay. Missing or malformed persisted state must fail typed
 * rather than re-reading disk or evidence. Every persisted field is validated,
 * including optional prompt sections, bounded run ids and the shared
 * evidence-coverage shape.
 */
export function validatePersistedProjectReviewPrepared(
  value: unknown,
):
  | { readonly ok: true; readonly value: ProjectReviewPromptInput }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(value)) {
    return { ok: false, reason: "must be a plain object" };
  }
  if (!hasOnlyKeys(value, PREPARED_KEYS)) {
    return { ok: false, reason: "has unknown fields" };
  }
  const input = value.input;
  if (!isPlainRecord(input)) {
    return { ok: false, reason: "input must be a plain object" };
  }
  if (!hasOnlyKeys(input, NORMALIZED_INPUT_KEYS)) {
    return { ok: false, reason: "input has unknown fields" };
  }
  if (
    typeof input.family !== "string" ||
    !(PROJECT_REVIEW_FAMILIES as readonly string[]).includes(input.family)
  ) {
    return { ok: false, reason: "input.family is invalid" };
  }
  if (
    typeof input.scope !== "string" ||
    input.scope.trim().length === 0 ||
    input.scope.length > PROJECT_REVIEW_LIMITS.maxScopeLength
  ) {
    return { ok: false, reason: "input.scope is invalid" };
  }
  if (
    typeof input.maxFindings !== "number" ||
    !Number.isInteger(input.maxFindings) ||
    input.maxFindings < PROJECT_REVIEW_LIMITS.minFindings ||
    input.maxFindings > PROJECT_REVIEW_LIMITS.maxFindings
  ) {
    return { ok: false, reason: "input.maxFindings is invalid" };
  }
  if (
    input.paths !== undefined &&
    !isBoundedStringArray(
      input.paths,
      PROJECT_REVIEW_LIMITS.maxPaths,
      PROJECT_REVIEW_LIMITS.maxPathLength,
    )
  ) {
    return { ok: false, reason: "input.paths is invalid" };
  }
  if (
    input.context !== undefined &&
    !isNonEmptyBoundedString(input.context, PROJECT_REVIEW_LIMITS.maxContextLength)
  ) {
    return { ok: false, reason: "input.context is invalid" };
  }
  if (
    input.runIds !== undefined &&
    !isBoundedStringArray(
      input.runIds,
      PROJECT_REVIEW_LIMITS.maxRunIds,
      PROJECT_REVIEW_LIMITS.maxRunIdLength,
    )
  ) {
    return { ok: false, reason: "input.runIds is invalid" };
  }
  if (
    typeof value.architectureAvailability !== "string" ||
    !OPTIONAL_CONTEXT_AVAILABILITIES.has(value.architectureAvailability)
  ) {
    return { ok: false, reason: "architectureAvailability is invalid" };
  }
  if (
    value.architectureSection !== undefined &&
    !isNonEmptyBoundedString(value.architectureSection, MAX_PERSISTED_SECTION_LENGTH)
  ) {
    return { ok: false, reason: "architectureSection is invalid" };
  }
  if (
    typeof value.verificationAvailability !== "string" ||
    !OPTIONAL_CONTEXT_AVAILABILITIES.has(value.verificationAvailability)
  ) {
    return { ok: false, reason: "verificationAvailability is invalid" };
  }
  if (
    typeof value.verificationSection !== "string" ||
    !isNonEmptyBoundedString(value.verificationSection, MAX_PERSISTED_SECTION_LENGTH)
  ) {
    return { ok: false, reason: "verificationSection is invalid" };
  }
  if (
    value.evidenceDigest !== undefined &&
    !isNonEmptyBoundedString(value.evidenceDigest, PROJECT_REVIEW_LIMITS.maxEvidenceDigestLength)
  ) {
    return { ok: false, reason: "evidenceDigest is invalid" };
  }
  if (value.evidenceCoverage !== undefined) {
    if (!isPlainRecord(value.evidenceCoverage)) {
      return { ok: false, reason: "evidenceCoverage is invalid" };
    }
    if (evidenceCoverageShape.diagnostics(value.evidenceCoverage).length > 0) {
      return { ok: false, reason: "evidenceCoverage is invalid" };
    }
  }
  if (
    value.runIds !== undefined &&
    !isBoundedStringArray(
      value.runIds,
      PROJECT_REVIEW_LIMITS.maxRunIds,
      PROJECT_REVIEW_LIMITS.maxRunIdLength,
    )
  ) {
    return { ok: false, reason: "runIds is invalid" };
  }
  if (
    value.projectFlowsDigest !== undefined &&
    !isNonEmptyBoundedString(value.projectFlowsDigest, PROJECT_FLOW_STORE_LIMITS.maxDigestLength)
  ) {
    return { ok: false, reason: "projectFlowsDigest is invalid" };
  }
  if (
    value.projectFlowStore !== undefined &&
    value.projectFlowStore !== "present" &&
    value.projectFlowStore !== "absent"
  ) {
    return { ok: false, reason: "projectFlowStore is invalid" };
  }
  return { ok: true, value: value as unknown as ProjectReviewPromptInput };
}
