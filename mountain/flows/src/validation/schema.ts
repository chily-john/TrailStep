import { jsonSchema } from "@trailstep/authoring";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  type AgentCellArtifact,
  type AgentCellCheck,
  type AgentCellFinding,
  isValidAgentCellChecks,
  isValidAgentCellFindings,
} from "../shared/agent-cell/agent-cell.js";
import type { CommandCheckClassification } from "../shared/command-checks/command-checks.js";
import {
  type ResolvedVerificationContract,
  VERIFICATION_COMMAND_KEYS,
  type VerificationCommandKey,
  type VerificationContractFailure,
} from "../shared/verification-contract/verification-contract.js";
import type { SurfaceCommandRecord, SurfacePlanResult } from "./runner/runner.js";
import { VALIDATION_LIMITS } from "./runner/runner.js";
import type { SurfaceContractResolution } from "./surface-contract/surface-contract.js";

export const VALIDATION_TIERS = ["focused", "gate", "surface", "preflight"] as const;
export type ValidationTier = (typeof VALIDATION_TIERS)[number];

export const VALIDATION_FAILURE_CODES = {
  invalidInput: "validation_input_invalid",
  contractEmpty: "validation_contract_empty",
  commandUnavailable: "validation_command_unavailable",
  tmpDirUnavailable: "validation_tmp_dir_unavailable",
  artifactsDirOutsideTmp: "validation_artifacts_dir_outside_tmp",
  noChecks: "validation_no_checks",
  surfaceContractMissing: "validation_surface_contract_missing",
  replayStateMissing: "validation_replay_state_missing",
  replayStateInvalid: "validation_replay_state_invalid",
} as const;

export const VALIDATION_STATE_KEYS = {
  input: "validation.input",
  verification: "validation.verification",
  surface: "validation.surface",
  plan: "validation.plan",
  result: "validation.result",
  output: "validation.output",
} as const;

const VALIDATION_FINDING_REQUIRED_FIX_MAX_LENGTH = 1_000;
export const VALIDATION_PATH_MAX_LENGTH = 4_096;
export const VALIDATION_CHECK_EXCERPT_MAX_LENGTH = 1_000;
const VALIDATION_FINDING_SUMMARY_MAX_LENGTH = AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH;
export const VALIDATION_CHECK_COMMAND_MAX_LENGTH = AGENT_CELL_CHECK_COMMAND_MAX_LENGTH;

function clipText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

export function validationFinding(
  summary: string,
  options: { readonly file?: string; readonly requiredFix?: string } = {},
): ValidationFinding {
  return {
    severity: "blocking",
    summary: clipText(summary, VALIDATION_FINDING_SUMMARY_MAX_LENGTH),
    ...(options.file === undefined ? {} : { file: clipText(options.file, 500) }),
    ...(options.requiredFix === undefined
      ? {}
      : {
          requiredFix: clipText(options.requiredFix, VALIDATION_FINDING_REQUIRED_FIX_MAX_LENGTH),
        }),
  };
}

export interface ValidationInput extends Record<string, unknown> {
  /** Target project/cwd; defaults to projectCwd, then executionCwd. */
  readonly targetCwd?: string;
  readonly tier: ValidationTier;
  /** Optional artifact destination override; must resolve inside the run tmpDir. */
  readonly artifactsDir?: string;
  /** Optional command timeout bound in milliseconds (1..VALIDATION_LIMITS.maxTimeoutMs). */
  readonly timeoutMs?: number;
}

export interface NormalizedValidationInput extends Record<string, unknown> {
  readonly targetCwd: string;
  readonly tier: ValidationTier;
  readonly artifactsDir?: string;
  readonly timeoutMs?: number;
}

export type ValidationFinding = AgentCellFinding;
export type ValidationCheck = AgentCellCheck;
export type ValidationArtifact = AgentCellArtifact;

export interface VerificationValidationCommandRecord extends Record<string, unknown> {
  readonly source: "verification";
  readonly command: string;
  readonly cwd: string;
  readonly passed: boolean;
  readonly classification: CommandCheckClassification;
  readonly key: VerificationCommandKey;
  readonly reason?: string;
  readonly outputExcerpt?: string;
}

export type SurfaceValidationCommandRecord = SurfaceCommandRecord & {
  readonly source: "surface";
};

export type ValidationCommandRecord =
  | VerificationValidationCommandRecord
  | SurfaceValidationCommandRecord;

export type ValidationOutput = Omit<SurfacePlanResult, "commands"> & {
  readonly status: "completed" | "blocked";
  readonly commands: readonly ValidationCommandRecord[];
} & Record<string, unknown>;

export type PersistedValidationInput =
  | { readonly ok: true; readonly input: NormalizedValidationInput }
  | { readonly ok: false; readonly finding: ValidationFinding };

export type PersistedVerificationResolution =
  | { readonly ok: true; readonly contract: ResolvedVerificationContract }
  | { readonly ok: false; readonly failure: VerificationContractFailure };

export type PersistedSurfaceResolution = SurfaceContractResolution;

export interface ValidationPlan extends Record<string, unknown> {
  readonly targetCwd: string;
  readonly tier: ValidationTier;
  readonly scratchDir: string | undefined;
  readonly artifactsDir: string | undefined;
  readonly verificationKeys: readonly VerificationCommandKey[];
  readonly runSurface: boolean;
  readonly timeoutMs: number | undefined;
  readonly blockers: readonly ValidationFinding[];
}

export type ValidationExecutionResult = Omit<SurfacePlanResult, "commands"> & {
  readonly commands: readonly ValidationCommandRecord[];
} & Record<string, unknown>;

const findingShape = {
  type: "object",
  properties: {
    severity: { type: "string", enum: ["blocking", "advisory"] },
    summary: { type: "string", maxLength: VALIDATION_FINDING_SUMMARY_MAX_LENGTH },
    file: { type: "string", maxLength: 500 },
    requiredFix: { type: "string", maxLength: VALIDATION_FINDING_REQUIRED_FIX_MAX_LENGTH },
  },
  required: ["severity", "summary"],
  additionalProperties: false,
} as const;

const checkShape = {
  type: "object",
  properties: {
    command: { type: "string", maxLength: VALIDATION_CHECK_COMMAND_MAX_LENGTH },
    passed: { type: "boolean" },
    provenance: { type: "string", enum: ["runner"] },
    outputExcerpt: { type: "string", maxLength: VALIDATION_CHECK_EXCERPT_MAX_LENGTH },
  },
  required: ["command", "passed", "provenance"],
  additionalProperties: false,
} as const;

const artifactShape = {
  type: "object",
  properties: {
    name: { type: "string" },
    path: { type: "string" },
    mediaType: { type: "string" },
  },
  required: ["name", "path"],
  additionalProperties: false,
} as const;

const commandShape = {
  type: "object",
  properties: {
    source: { type: "string", enum: ["verification", "surface"] },
    command: { type: "string" },
    cwd: { type: "string" },
    passed: { type: "boolean" },
    classification: { type: "string", enum: ["passed", "failed", "vacuous", "skipped"] },
    argv: { type: "array", items: { type: "string" } },
    key: { type: "string" },
    reason: { type: "string" },
    outputExcerpt: { type: "string" },
    surfaceId: { type: "string" },
    phase: { type: "string", enum: ["launch", "readiness", "drive", "simulation"] },
    id: { type: "string" },
    exitCode: { type: ["number", "null"] },
    signal: { type: ["string", "null"] },
    timedOut: { type: "boolean" },
    aborted: { type: "boolean" },
    seed: { type: "number" },
    size: { type: "number" },
    metricsPath: { type: "string" },
  },
  required: ["source", "command", "cwd", "passed"],
  additionalProperties: false,
} as const;

const PERSISTED_INPUT_SUCCESS_KEYS: ReadonlySet<string> = new Set(["ok", "input"]);
const PERSISTED_INPUT_FAILURE_KEYS: ReadonlySet<string> = new Set(["ok", "finding"]);
const NORMALIZED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "targetCwd",
  "tier",
  "artifactsDir",
  "timeoutMs",
]);
const VALIDATION_PLAN_KEYS: ReadonlySet<string> = new Set([
  "targetCwd",
  "tier",
  "scratchDir",
  "artifactsDir",
  "verificationKeys",
  "runSurface",
  "timeoutMs",
  "blockers",
]);
const VALIDATION_RESULT_KEYS: ReadonlySet<string> = new Set([
  "checks",
  "findings",
  "commands",
  "artifacts",
]);
const COMMAND_KEYS: ReadonlySet<string> = new Set(Object.keys(commandShape.properties));
const ARTIFACT_KEYS: ReadonlySet<string> = new Set(Object.keys(artifactShape.properties));
const COMMAND_SOURCES: ReadonlySet<string> = new Set(["verification", "surface"]);
const COMMAND_CLASSIFICATIONS: ReadonlySet<string> = new Set([
  "passed",
  "failed",
  "vacuous",
  "skipped",
]);
const COMMAND_PHASES: ReadonlySet<string> = new Set(["launch", "readiness", "drive", "simulation"]);

export type PersistedValidationRead<T> =
  | { readonly valid: true; readonly value: T }
  | { readonly valid: false; readonly reason: string };

function invalidPersisted(reason: string): { readonly valid: false; readonly reason: string } {
  return { valid: false, reason };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function isBoundedNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isValidationTier(value: unknown): value is ValidationTier {
  return typeof value === "string" && (VALIDATION_TIERS as readonly string[]).includes(value);
}

function isPersistedTimeoutMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= VALIDATION_LIMITS.maxTimeoutMs
  );
}

function isVerificationCommandKey(value: unknown): value is VerificationCommandKey {
  return (
    typeof value === "string" && (VERIFICATION_COMMAND_KEYS as readonly string[]).includes(value)
  );
}

function validatePersistedNormalizedInput(
  value: unknown,
): PersistedValidationRead<NormalizedValidationInput> {
  if (!isPlainObject(value)) return invalidPersisted("input.not_an_object");
  if (!hasOnlyKeys(value, NORMALIZED_INPUT_KEYS)) return invalidPersisted("input.unknown_field");
  if (
    !Object.hasOwn(value, "targetCwd") ||
    !isBoundedNonEmptyString(value.targetCwd, VALIDATION_PATH_MAX_LENGTH)
  ) {
    return invalidPersisted("input.targetCwd");
  }
  if (!Object.hasOwn(value, "tier") || !isValidationTier(value.tier)) {
    return invalidPersisted("input.tier");
  }
  let artifactsDir: string | undefined;
  if (Object.hasOwn(value, "artifactsDir") && value.artifactsDir !== undefined) {
    if (!isBoundedNonEmptyString(value.artifactsDir, VALIDATION_PATH_MAX_LENGTH)) {
      return invalidPersisted("input.artifactsDir");
    }
    artifactsDir = value.artifactsDir;
  }
  let timeoutMs: number | undefined;
  if (Object.hasOwn(value, "timeoutMs") && value.timeoutMs !== undefined) {
    if (!isPersistedTimeoutMs(value.timeoutMs)) {
      return invalidPersisted("input.timeoutMs");
    }
    timeoutMs = value.timeoutMs;
  }
  return {
    valid: true,
    value: {
      targetCwd: value.targetCwd,
      tier: value.tier,
      ...(artifactsDir === undefined ? {} : { artifactsDir }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  };
}

/**
 * Validates the persisted `PersistedValidationInput` read on completed-step
 * replay. Closed shape: unknown keys, malformed findings, invalid normalized
 * input fields and out-of-bounds values fail closed instead of flowing into
 * the plan. Findings reuse the shared bounded finder validation.
 */
export function validatePersistedValidationInput(
  value: unknown,
): PersistedValidationRead<PersistedValidationInput> {
  if (!isPlainObject(value)) return invalidPersisted("not_an_object");
  if (!Object.hasOwn(value, "ok") || typeof value.ok !== "boolean") {
    return invalidPersisted("ok");
  }
  if (value.ok) {
    if (!hasOnlyKeys(value, PERSISTED_INPUT_SUCCESS_KEYS)) {
      return invalidPersisted("unknown_field");
    }
    if (!Object.hasOwn(value, "input")) return invalidPersisted("missing_input");
    const input = validatePersistedNormalizedInput(value.input);
    if (!input.valid) return invalidPersisted(input.reason);
    return { valid: true, value: { ok: true, input: input.value } };
  }
  if (!hasOnlyKeys(value, PERSISTED_INPUT_FAILURE_KEYS)) {
    return invalidPersisted("unknown_field");
  }
  if (!Object.hasOwn(value, "finding")) return invalidPersisted("missing_finding");
  if (!isValidAgentCellFindings([value.finding])) return invalidPersisted("finding");
  return { valid: true, value: { ok: false, finding: value.finding as ValidationFinding } };
}

/**
 * Validates the persisted `ValidationPlan` read on completed-step replay.
 * The plan is closed-shape: paths, tier, verification keys, timeout, boolean
 * surface flag and blockers (shared bounded findings) must all be valid.
 */
export function validatePersistedValidationPlan(
  value: unknown,
): PersistedValidationRead<ValidationPlan> {
  if (!isPlainObject(value)) return invalidPersisted("not_an_object");
  if (!hasOnlyKeys(value, VALIDATION_PLAN_KEYS)) return invalidPersisted("unknown_field");
  if (
    !Object.hasOwn(value, "targetCwd") ||
    !isBoundedNonEmptyString(value.targetCwd, VALIDATION_PATH_MAX_LENGTH)
  ) {
    return invalidPersisted("targetCwd");
  }
  if (!Object.hasOwn(value, "tier") || !isValidationTier(value.tier)) {
    return invalidPersisted("tier");
  }
  for (const key of ["scratchDir", "artifactsDir"] as const) {
    if (
      Object.hasOwn(value, key) &&
      value[key] !== undefined &&
      !isBoundedNonEmptyString(value[key], VALIDATION_PATH_MAX_LENGTH)
    ) {
      return invalidPersisted(key);
    }
  }
  if (
    !Object.hasOwn(value, "verificationKeys") ||
    !Array.isArray(value.verificationKeys) ||
    !value.verificationKeys.every(isVerificationCommandKey)
  ) {
    return invalidPersisted("verificationKeys");
  }
  if (!Object.hasOwn(value, "runSurface") || typeof value.runSurface !== "boolean") {
    return invalidPersisted("runSurface");
  }
  if (
    Object.hasOwn(value, "timeoutMs") &&
    value.timeoutMs !== undefined &&
    !isPersistedTimeoutMs(value.timeoutMs)
  ) {
    return invalidPersisted("timeoutMs");
  }
  if (!Object.hasOwn(value, "blockers") || !isValidAgentCellFindings(value.blockers)) {
    return invalidPersisted("blockers");
  }
  return { valid: true, value: value as unknown as ValidationPlan };
}

function isValidValidationArtifact(value: unknown): value is ValidationArtifact {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ARTIFACT_KEYS)) return false;
  if (
    !Object.hasOwn(value, "name") ||
    !Object.hasOwn(value, "path") ||
    typeof value.name !== "string" ||
    value.name.trim().length === 0 ||
    typeof value.path !== "string" ||
    value.path.trim().length === 0
  ) {
    return false;
  }
  return !Object.hasOwn(value, "mediaType") || typeof value.mediaType === "string";
}

function isValidValidationCommandRecord(value: unknown): value is ValidationCommandRecord {
  if (!isPlainObject(value) || !hasOnlyKeys(value, COMMAND_KEYS)) return false;
  if (!Object.hasOwn(value, "source") || typeof value.source !== "string") return false;
  if (!COMMAND_SOURCES.has(value.source)) return false;
  if (
    !Object.hasOwn(value, "command") ||
    typeof value.command !== "string" ||
    value.command.trim().length === 0
  ) {
    return false;
  }
  if (
    !Object.hasOwn(value, "cwd") ||
    typeof value.cwd !== "string" ||
    value.cwd.trim().length === 0
  ) {
    return false;
  }
  if (!Object.hasOwn(value, "passed") || typeof value.passed !== "boolean") return false;
  if (
    Object.hasOwn(value, "classification") &&
    (typeof value.classification !== "string" || !COMMAND_CLASSIFICATIONS.has(value.classification))
  ) {
    return false;
  }
  if (
    Object.hasOwn(value, "argv") &&
    (!Array.isArray(value.argv) || !value.argv.every((item) => typeof item === "string"))
  ) {
    return false;
  }
  for (const key of ["key", "reason", "outputExcerpt", "surfaceId", "id", "metricsPath"] as const) {
    if (Object.hasOwn(value, key) && typeof value[key] !== "string") return false;
  }
  if (
    Object.hasOwn(value, "phase") &&
    (typeof value.phase !== "string" || !COMMAND_PHASES.has(value.phase))
  ) {
    return false;
  }
  if (
    Object.hasOwn(value, "exitCode") &&
    value.exitCode !== null &&
    typeof value.exitCode !== "number"
  ) {
    return false;
  }
  if (Object.hasOwn(value, "signal") && value.signal !== null && typeof value.signal !== "string") {
    return false;
  }
  for (const key of ["timedOut", "aborted"] as const) {
    if (Object.hasOwn(value, key) && typeof value[key] !== "boolean") return false;
  }
  for (const key of ["seed", "size"] as const) {
    if (Object.hasOwn(value, key) && typeof value[key] !== "number") return false;
  }
  return true;
}

/**
 * Validates the persisted `ValidationExecutionResult` read on replay. Checks
 * and findings use the shared bounded validators; checks must be
 * runner-provenance; commands and artifacts must match their closed output
 * shapes so corrupt data cannot bypass reporting or crash it.
 */
export function validatePersistedValidationResult(
  value: unknown,
): PersistedValidationRead<ValidationExecutionResult> {
  if (!isPlainObject(value)) return invalidPersisted("not_an_object");
  if (!hasOnlyKeys(value, VALIDATION_RESULT_KEYS)) return invalidPersisted("unknown_field");
  if (!Object.hasOwn(value, "checks") || !isValidAgentCellChecks(value.checks)) {
    return invalidPersisted("checks");
  }
  if (!value.checks.every((check) => check.provenance === "runner")) {
    return invalidPersisted("checks.provenance");
  }
  if (!Object.hasOwn(value, "findings") || !isValidAgentCellFindings(value.findings)) {
    return invalidPersisted("findings");
  }
  if (
    !Object.hasOwn(value, "commands") ||
    !Array.isArray(value.commands) ||
    !value.commands.every(isValidValidationCommandRecord)
  ) {
    return invalidPersisted("commands");
  }
  if (
    !Object.hasOwn(value, "artifacts") ||
    !Array.isArray(value.artifacts) ||
    !value.artifacts.every(isValidValidationArtifact)
  ) {
    return invalidPersisted("artifacts");
  }
  return { valid: true, value: value as unknown as ValidationExecutionResult };
}

export const validationInputShape = jsonSchema<ValidationInput>({
  type: "object",
  properties: {
    targetCwd: {
      type: "string",
      description:
        "Target project directory or working directory; defaults to project/execution cwd.",
    },
    tier: {
      type: "string",
      enum: [...VALIDATION_TIERS],
      description:
        "focused runs focusedTests; gate runs fullGate; surface runs the surface contract or realSurface fallback; preflight runs fullGate plus surface-or-realSurface.",
    },
    artifactsDir: {
      type: "string",
      description:
        "Optional artifact destination override; must resolve inside the run tmpDir or the run is blocked.",
    },
    timeoutMs: {
      type: "integer",
      minimum: 1,
      maximum: VALIDATION_LIMITS.maxTimeoutMs,
      description: "Optional verification/surface timeout bound in milliseconds.",
    },
  },
  required: ["tier"],
  additionalProperties: false,
});

export const validationOutputShape = jsonSchema<ValidationOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "blocked"] },
    findings: { type: "array", items: findingShape },
    checks: { type: "array", items: checkShape },
    commands: { type: "array", items: commandShape },
    artifacts: { type: "array", items: artifactShape },
  },
  required: ["status", "findings", "checks", "commands", "artifacts"],
  additionalProperties: false,
});
