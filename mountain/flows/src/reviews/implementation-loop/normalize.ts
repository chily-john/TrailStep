import {
  type AgentCellCheck,
  type AgentCellFinding,
  normalizeAgentCellChecks,
  normalizeAgentCellFindings,
} from "../../shared/agent-cell/agent-cell.js";
import { validatePersistedVerificationContract } from "../../shared/verification-contract/verification-contract.js";
import { validatePersistedSurfaceResolution } from "../../validation/surface-contract/surface-contract.js";
import {
  type PersistedSurfaceResolution,
  surfaceContractSection,
  VALIDATION_FAILURE_CODES,
  type ValidationCheck,
  type ValidationExecutionResult,
  type ValidationFinding,
  validationFinding,
} from "../../validation/validation.js";
import {
  IMPLEMENTATION_LOOP_FAILURE_CODES,
  IMPLEMENTATION_LOOP_LIMITS,
  IMPLEMENTATION_LOOP_TIERS,
  type ImplementationLoopImplementResult,
  type ImplementationLoopInput,
  type ImplementationLoopPlanResult,
  type ImplementationLoopPrepared,
  type ImplementationLoopReviewResult,
  type ImplementationLoopTier,
  implementationLoopInput,
  type NormalizedImplementationLoopInput,
} from "./schema.js";

export function parseInputResult(raw: unknown):
  | { readonly ok: true; readonly input: NormalizedImplementationLoopInput }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    } {
  const diagnostics = implementationLoopInput.diagnostics(raw);
  if (diagnostics.length > 0) {
    return {
      ok: false,
      failure: {
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidInput,
        message: "implementationLoop input failed schema validation.",
        details: { diagnostics },
      },
    };
  }
  return { ok: true, input: normalizeImplementationLoopInput(raw as ImplementationLoopInput) };
}

export function normalizeImplementationLoopInput(
  input: ImplementationLoopInput,
): NormalizedImplementationLoopInput {
  const request = input.request.trim();
  const context = boundedOptionalText(input.context, IMPLEMENTATION_LOOP_LIMITS.maxContextLength);
  const verificationTier = IMPLEMENTATION_LOOP_TIERS.includes(
    input.verificationTier as ImplementationLoopTier,
  )
    ? (input.verificationTier as ImplementationLoopTier)
    : "gate";
  const rawAttempts = input.maxFixAttempts;
  const maxFixAttempts =
    rawAttempts === undefined || !Number.isFinite(rawAttempts)
      ? IMPLEMENTATION_LOOP_LIMITS.defaultFixAttempts
      : Math.min(
          IMPLEMENTATION_LOOP_LIMITS.maxFixAttempts,
          Math.max(IMPLEMENTATION_LOOP_LIMITS.minFixAttempts, Math.floor(rawAttempts)),
        );
  return {
    request,
    ...(context === undefined ? {} : { context }),
    verificationTier,
    maxFixAttempts,
  };
}

export function normalizeChangedFiles(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const files: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (files.length >= IMPLEMENTATION_LOOP_LIMITS.maxChangedFiles) {
      break;
    }
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const bounded = clipText(trimmed, IMPLEMENTATION_LOOP_LIMITS.maxChangedFileLength);
    if (seen.has(bounded)) {
      continue;
    }
    seen.add(bounded);
    files.push(bounded);
  }
  return files;
}

export function normalizePlanResult(value: unknown): ImplementationLoopPlanResult | undefined {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PLAN_KEYS)) {
    return undefined;
  }
  if (value.status !== "completed" && value.status !== "blocked") {
    return undefined;
  }
  const summary = boundedRequiredText(value.summary, IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength);
  const plan = boundedRequiredText(value.plan, IMPLEMENTATION_LOOP_LIMITS.maxPlanLength);
  if (summary === undefined || plan === undefined) {
    return undefined;
  }
  return { status: value.status, summary, plan };
}

export function normalizeReviewResult(value: unknown): ImplementationLoopReviewResult | undefined {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, REVIEW_KEYS)) {
    return undefined;
  }
  if (value.status !== "completed" && value.status !== "blocked") {
    return undefined;
  }
  const summary = boundedRequiredText(value.summary, IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength);
  if (summary === undefined || !Array.isArray(value.findings)) {
    return undefined;
  }
  return {
    status: value.status,
    summary,
    findings: normalizeAgentCellFindings(value.findings),
  };
}

export function normalizeImplementResult(
  value: unknown,
): ImplementationLoopImplementResult | undefined {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, IMPLEMENT_KEYS)) {
    return undefined;
  }
  if (value.status !== "completed" && value.status !== "blocked") {
    return undefined;
  }
  const summary = boundedRequiredText(value.summary, IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength);
  if (summary === undefined) {
    return undefined;
  }
  const changedFiles =
    value.changedFiles === undefined ? undefined : normalizeChangedFiles(value.changedFiles);
  return {
    status: value.status,
    summary,
    ...(changedFiles === undefined ? {} : { changedFiles }),
  };
}

export function normalizeValidationChecks(
  checks: readonly ValidationCheck[] | undefined,
): readonly AgentCellCheck[] {
  const runnerChecks = (checks ?? []).map((check) => ({
    command: clipText(check.command, IMPLEMENTATION_LOOP_LIMITS.maxCheckCommandLength),
    passed: check.passed,
    provenance: "runner" as const,
    ...(check.outputExcerpt === undefined
      ? {}
      : { outputExcerpt: clipText(check.outputExcerpt, 1_000) }),
  }));
  return normalizeAgentCellChecks(runnerChecks).filter((check) => check.provenance === "runner");
}

export function normalizeValidationFindings(
  findings: readonly ValidationFinding[] | undefined,
): readonly AgentCellFinding[] {
  return normalizeAgentCellFindings(findings ?? []);
}

export function validationResultPassed(result: ValidationExecutionResult): boolean {
  return (
    result.checks.length > 0 &&
    result.checks.every((check) => check.passed) &&
    !result.findings.some((finding) => finding.severity === "blocking")
  );
}

export function ensureValidationChecksFinding(
  result: ValidationExecutionResult,
): ValidationExecutionResult {
  if (
    result.checks.length === 0 &&
    !result.findings.some((finding) => finding.severity === "blocking")
  ) {
    return {
      ...result,
      findings: [
        ...result.findings,
        validationFinding(
          `${VALIDATION_FAILURE_CODES.noChecks}: validation produced no checks; refusing to report success.`,
          { requiredFix: "Resolve the contract/plan blockers so at least one check runs." },
        ),
      ],
    };
  }
  return result;
}

export function replayMissingValidationResult(round: number): ValidationExecutionResult {
  return {
    checks: [],
    findings: [
      validationFinding(
        `${IMPLEMENTATION_LOOP_FAILURE_CODES.validationReplayMissing}: deterministic validation result for round ${round} is missing or corrupt on replay.`,
        { requiredFix: "Start a fresh run so deterministic validation persists its result." },
      ),
    ],
    commands: [],
    artifacts: [],
  };
}

export function failedValidationSummary(result: ValidationExecutionResult): string {
  const blocking = result.findings.filter((finding) => finding.severity === "blocking");
  if (blocking.length > 0) {
    return clipText(
      blocking[0]?.summary ?? "validation failed",
      IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
    );
  }
  const failedCheck = result.checks.find((check) => !check.passed);
  if (failedCheck !== undefined) {
    return clipText(
      `Validation check failed: ${failedCheck.command}`,
      IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
    );
  }
  return "Deterministic validation did not pass.";
}

export interface PersistedImplementationLoopPreparedValidation {
  readonly ok: boolean;
  readonly value?: ImplementationLoopPrepared;
  readonly reason?: string;
}

export function validatePersistedImplementationLoopPrepared(
  value: unknown,
): PersistedImplementationLoopPreparedValidation {
  if (!isPlainRecord(value)) {
    return { ok: false, reason: "must be a plain object" };
  }
  if (!hasOnlyKeys(value, PREPARED_KEYS)) {
    return { ok: false, reason: "has unknown fields" };
  }
  const input = value.input;
  if (!isPlainRecord(input) || !hasOnlyKeys(input, NORMALIZED_INPUT_KEYS)) {
    return { ok: false, reason: "input is invalid" };
  }
  if (implementationLoopInput.diagnostics(input).length > 0) {
    return { ok: false, reason: "input is invalid" };
  }
  if (
    typeof input.verificationTier !== "string" ||
    !(IMPLEMENTATION_LOOP_TIERS as readonly string[]).includes(input.verificationTier)
  ) {
    return { ok: false, reason: "input.verificationTier is invalid" };
  }
  if (
    typeof input.maxFixAttempts !== "number" ||
    !Number.isInteger(input.maxFixAttempts) ||
    input.maxFixAttempts < IMPLEMENTATION_LOOP_LIMITS.minFixAttempts ||
    input.maxFixAttempts > IMPLEMENTATION_LOOP_LIMITS.maxFixAttempts
  ) {
    return { ok: false, reason: "input.maxFixAttempts is invalid" };
  }
  if (typeof value.projectDirectory !== "string" || value.projectDirectory.trim().length === 0) {
    return { ok: false, reason: "projectDirectory is invalid" };
  }
  if (!OPTIONAL_CONTEXT_AVAILABILITIES.has(value.architectureAvailability as string)) {
    return { ok: false, reason: "architectureAvailability is invalid" };
  }
  if (
    value.architectureSection !== undefined &&
    !isNonEmptyBoundedString(value.architectureSection, IMPLEMENTATION_LOOP_LIMITS.maxSectionLength)
  ) {
    return { ok: false, reason: "architectureSection is invalid" };
  }
  if (!OPTIONAL_CONTEXT_AVAILABILITIES.has(value.verificationAvailability as string)) {
    return { ok: false, reason: "verificationAvailability is invalid" };
  }
  if (
    !isNonEmptyBoundedString(
      value.verificationSection,
      IMPLEMENTATION_LOOP_LIMITS.maxValidationSectionLength,
    )
  ) {
    return { ok: false, reason: "verificationSection is invalid" };
  }
  if (
    value.surfaceAvailability !== "present" &&
    value.surfaceAvailability !== "absent" &&
    value.surfaceAvailability !== "degraded"
  ) {
    return { ok: false, reason: "surfaceAvailability is invalid" };
  }
  if (
    !isNonEmptyBoundedString(
      value.surfaceSection,
      IMPLEMENTATION_LOOP_LIMITS.maxValidationSectionLength,
    )
  ) {
    return { ok: false, reason: "surfaceSection is invalid" };
  }
  if (!isValidPersistedVerificationResolution(value.verification)) {
    return { ok: false, reason: "verification resolution is invalid" };
  }
  const surfaceResolution = validatePersistedSurfaceResolution(value.surface, "prepare-loop");
  if (!surfaceResolution.ok) {
    return { ok: false, reason: "surface resolution is invalid" };
  }
  return { ok: true, value: value as unknown as ImplementationLoopPrepared };
}

function isValidPersistedVerificationResolution(value: unknown): boolean {
  if (!isPlainRecord(value) || typeof value.ok !== "boolean") {
    return false;
  }
  if (value.ok === true) {
    return validatePersistedVerificationContract(value.contract, "prepare-loop").ok;
  }
  const failure = value.failure;
  return (
    isPlainRecord(failure) &&
    typeof failure.code === "string" &&
    typeof failure.message === "string" &&
    typeof failure.path === "string" &&
    typeof failure.stepId === "string"
  );
}

export function surfaceResolutionSection(surface: PersistedSurfaceResolution): {
  readonly availability: "present" | "absent" | "degraded";
  readonly section: string;
} {
  if (!surface.ok) {
    return {
      availability: "degraded",
      section: [
        "## Project surface contract",
        "",
        "Source: degraded (project surface contract unavailable)",
        `${surface.failure.code}: ${surface.failure.message}`,
        "Report the degraded surface contract instead of inventing surfaces.",
      ].join("\n"),
    };
  }
  if (!surface.present) {
    return {
      availability: "absent",
      section: surfaceContractSection(undefined),
    };
  }
  return {
    availability: "present",
    section: surfaceContractSection(surface.contract),
  };
}

export function boundSummary(value: string): string {
  return clipText(value.trim(), IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength);
}

function clipText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function boundedOptionalText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return clipText(trimmed, maxLength);
}

function boundedRequiredText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return clipText(trimmed, maxLength);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function isNonEmptyBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

const OPTIONAL_CONTEXT_AVAILABILITIES: ReadonlySet<string> = new Set([
  "present",
  "absent",
  "degraded",
]);
const PLAN_KEYS: ReadonlySet<string> = new Set(["status", "summary", "plan"]);
const REVIEW_KEYS: ReadonlySet<string> = new Set(["status", "summary", "findings"]);
const IMPLEMENT_KEYS: ReadonlySet<string> = new Set(["status", "summary", "changedFiles"]);
const PREPARED_KEYS: ReadonlySet<string> = new Set([
  "input",
  "projectDirectory",
  "architectureAvailability",
  "architectureSection",
  "verificationAvailability",
  "verificationSection",
  "surfaceAvailability",
  "surfaceSection",
  "verification",
  "surface",
]);
const NORMALIZED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "request",
  "context",
  "verificationTier",
  "maxFixAttempts",
]);
