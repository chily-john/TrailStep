import { jsonSchema } from "@trailstep/authoring";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  type AgentCellArtifact,
  type AgentCellCheck,
  type AgentCellFinding,
} from "../shared/agent-cell/agent-cell.js";
import type { CommandCheckClassification } from "../shared/command-checks/command-checks.js";
import type { SurfaceContractResolution } from "../shared/surface-contract/surface-contract.js";
import type { SurfaceCommandRecord, SurfacePlanResult } from "../shared/validation/validation.js";
import { VALIDATION_LIMITS } from "../shared/validation/validation.js";
import type {
  ResolvedVerificationContract,
  VerificationCommandKey,
  VerificationContractFailure,
} from "../shared/verification-contract/verification-contract.js";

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
