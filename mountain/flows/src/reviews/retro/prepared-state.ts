import { jsonSchema } from "@trailstep/authoring";
import type { EvidenceCoverage } from "../../shared/project-context/project-context.js";
import {
  evidenceCoverageJsonSchema,
  PROJECT_CONTEXT_LIMITS,
} from "../../shared/project-context/project-context.js";
import { PROJECT_FLOW_STORE_LIMITS } from "../reviews.js";
import { RETRO_LIMITS, type RetroPromptInput, retroInput } from "./schema.js";

const evidenceCoverageShape = jsonSchema<EvidenceCoverage>(evidenceCoverageJsonSchema);

const PREPARED_KEYS: ReadonlySet<string> = new Set([
  "input",
  "optionalContext",
  "evidence",
  "projectFlows",
]);
const OPTIONAL_CONTEXT_KEYS: ReadonlySet<string> = new Set([
  "architectureAvailability",
  "architectureSection",
  "verificationAvailability",
  "verificationSection",
]);
const EVIDENCE_KEYS: ReadonlySet<string> = new Set(["digest", "coverage"]);
const PROJECT_FLOWS_KEYS: ReadonlySet<string> = new Set(["digest", "availability"]);
const NORMALIZED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "since",
  "limit",
  "workflowId",
  "focus",
  "scope",
]);
const OPTIONAL_CONTEXT_AVAILABILITIES: ReadonlySet<string> = new Set([
  "present",
  "absent",
  "degraded",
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

/**
 * Fail-closed validation of a persisted prepared retro input read during
 * completed-step replay. Missing or malformed persisted state must fail typed
 * rather than re-reading disk or evidence. Every persisted field is validated,
 * including optional prompt sections and the shared evidence-coverage shape.
 */
export function validatePersistedRetroPrepared(
  value: unknown,
):
  | { readonly ok: true; readonly value: RetroPromptInput }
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
  if (retroInput.diagnostics(input).length > 0) {
    return { ok: false, reason: "input is invalid" };
  }
  if (
    typeof input.limit !== "number" ||
    !Number.isInteger(input.limit) ||
    input.limit < RETRO_LIMITS.minLimit ||
    input.limit > RETRO_LIMITS.maxLimit
  ) {
    return { ok: false, reason: "input.limit is invalid" };
  }
  if (
    input.since !== undefined &&
    !isNonEmptyBoundedString(input.since, RETRO_LIMITS.maxSinceLength)
  ) {
    return { ok: false, reason: "input.since is invalid" };
  }
  if (
    input.workflowId !== undefined &&
    !isNonEmptyBoundedString(input.workflowId, RETRO_LIMITS.maxWorkflowIdLength)
  ) {
    return { ok: false, reason: "input.workflowId is invalid" };
  }
  if (
    input.focus !== undefined &&
    !isNonEmptyBoundedString(input.focus, RETRO_LIMITS.maxFocusLength)
  ) {
    return { ok: false, reason: "input.focus is invalid" };
  }
  if (
    input.scope !== undefined &&
    !isNonEmptyBoundedString(input.scope, RETRO_LIMITS.maxScopeLength)
  ) {
    return { ok: false, reason: "input.scope is invalid" };
  }

  const optionalContext = value.optionalContext;
  if (!isPlainRecord(optionalContext)) {
    return { ok: false, reason: "optionalContext must be a plain object" };
  }
  if (!hasOnlyKeys(optionalContext, OPTIONAL_CONTEXT_KEYS)) {
    return { ok: false, reason: "optionalContext has unknown fields" };
  }
  if (
    typeof optionalContext.architectureAvailability !== "string" ||
    !OPTIONAL_CONTEXT_AVAILABILITIES.has(optionalContext.architectureAvailability)
  ) {
    return { ok: false, reason: "architectureAvailability is invalid" };
  }
  if (
    optionalContext.architectureSection !== undefined &&
    !isNonEmptyBoundedString(
      optionalContext.architectureSection,
      PROJECT_CONTEXT_LIMITS.maxArchitectureSectionLength,
    )
  ) {
    return { ok: false, reason: "architectureSection is invalid" };
  }
  if (
    typeof optionalContext.verificationAvailability !== "string" ||
    !OPTIONAL_CONTEXT_AVAILABILITIES.has(optionalContext.verificationAvailability)
  ) {
    return { ok: false, reason: "verificationAvailability is invalid" };
  }
  if (
    typeof optionalContext.verificationSection !== "string" ||
    !isNonEmptyBoundedString(
      optionalContext.verificationSection,
      PROJECT_CONTEXT_LIMITS.maxVerificationSectionLength,
    )
  ) {
    return { ok: false, reason: "verificationSection is invalid" };
  }

  const evidence = value.evidence;
  if (!isPlainRecord(evidence)) {
    return { ok: false, reason: "evidence must be a plain object" };
  }
  if (!hasOnlyKeys(evidence, EVIDENCE_KEYS)) {
    return { ok: false, reason: "evidence has unknown fields" };
  }
  if (
    typeof evidence.digest !== "string" ||
    !isNonEmptyBoundedString(evidence.digest, RETRO_LIMITS.maxEvidenceDigestLength)
  ) {
    return { ok: false, reason: "evidenceDigest is invalid" };
  }
  if (!isPlainRecord(evidence.coverage)) {
    return { ok: false, reason: "evidenceCoverage is invalid" };
  }
  if (evidenceCoverageShape.diagnostics(evidence.coverage).length > 0) {
    return { ok: false, reason: "evidenceCoverage is invalid" };
  }

  const projectFlows = value.projectFlows;
  if (!isPlainRecord(projectFlows)) {
    return { ok: false, reason: "projectFlows must be a plain object" };
  }
  if (!hasOnlyKeys(projectFlows, PROJECT_FLOWS_KEYS)) {
    return { ok: false, reason: "projectFlows has unknown fields" };
  }
  if (
    typeof projectFlows.digest !== "string" ||
    !isNonEmptyBoundedString(projectFlows.digest, PROJECT_FLOW_STORE_LIMITS.maxDigestLength)
  ) {
    return { ok: false, reason: "projectFlowsDigest is invalid" };
  }
  if (projectFlows.availability !== "present" && projectFlows.availability !== "absent") {
    return { ok: false, reason: "projectFlowStore is invalid" };
  }
  return { ok: true, value: value as unknown as RetroPromptInput };
}
