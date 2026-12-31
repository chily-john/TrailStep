import { jsonSchema } from "@trailstep/authoring";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  type AgentCellCheck,
  type AgentCellFinding,
  agentCellCheckJsonSchema,
  agentCellFindingsJsonSchema,
  type FindingReviewResult,
  MAX_AGENT_CELL_CHECKS,
  MAX_AGENT_CELL_FINDINGS,
} from "../../shared/agent-cell/agent-cell.js";
import type { OptionalContextAvailability } from "../../shared/project-context/project-context.js";
import type {
  PersistedSurfaceResolution,
  PersistedVerificationResolution,
  ValidationExecutionResult,
} from "../../validation/validation.js";

export const IMPLEMENTATION_LOOP_TIERS = ["focused", "gate", "preflight"] as const;
export type ImplementationLoopTier = (typeof IMPLEMENTATION_LOOP_TIERS)[number];

export const IMPLEMENTATION_LOOP_LIMITS = {
  maxRequestLength: 8_000,
  maxContextLength: 8_000,
  minFixAttempts: 0,
  maxFixAttempts: 5,
  defaultFixAttempts: 2,
  maxPlanAttempts: 2,
  maxPlanLength: 20_000,
  maxSummaryLength: 2_000,
  maxFindingSummaryLength: AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  maxChangeDescriptionLength: 1_000,
  maxChangedFiles: 200,
  maxChangedFileLength: 500,
  maxFindings: MAX_AGENT_CELL_FINDINGS,
  maxChecks: MAX_AGENT_CELL_CHECKS,
  maxCheckCommandLength: AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  maxSectionLength: 40_000,
  maxValidationSectionLength: 12_000,
} as const;

export const IMPLEMENTATION_LOOP_STATUSES = ["completed", "blocked"] as const;
export type ImplementationLoopStatus = (typeof IMPLEMENTATION_LOOP_STATUSES)[number];

export const IMPLEMENTATION_LOOP_FAILURE_CODES = {
  invalidInput: "implementation_loop_invalid_input",
  stateMissing: "implementation_loop_state_missing",
  stateInvalid: "implementation_loop_state_invalid",
  validationReplayMissing: "implementation_loop_validation_replay_missing",
  invalidOutput: "implementation_loop_invalid_output",
} as const;

export const IMPLEMENTATION_LOOP_STATE_KEYS = {
  prepared: "implementationLoop.prepared",
  plan: (attempt: number) => `implementationLoop.plan.${attempt}`,
  planReview: (attempt: number) => `implementationLoop.planReview.${attempt}`,
  implement: (planAttempt: number) => `implementationLoop.implement.${planAttempt}`,
  fix: (attempt: number) => `implementationLoop.fix.${attempt}`,
  validation: (round: number) => `implementationLoop.validation.${round}`,
  validationRoute: (round: number) => `implementationLoop.validationRoute.${round}`,
  review: (round: number) => `implementationLoop.review.${round}`,
  output: "implementationLoop.output",
} as const;

export interface ImplementationLoopInput extends Record<string, unknown> {
  readonly request: string;
  readonly context?: string;
  readonly verificationTier?: ImplementationLoopTier;
  readonly maxFixAttempts?: number;
}

export interface NormalizedImplementationLoopInput extends Record<string, unknown> {
  readonly request: string;
  readonly context?: string;
  readonly verificationTier: ImplementationLoopTier;
  readonly maxFixAttempts: number;
}

export interface ImplementationLoopOutput extends Record<string, unknown> {
  readonly status: ImplementationLoopStatus;
  readonly summary: string;
  readonly findings: readonly AgentCellFinding[];
  readonly checks: readonly AgentCellCheck[];
  readonly changedFiles: readonly string[];
}

export const implementationLoopInput = jsonSchema<ImplementationLoopInput>({
  type: "object",
  properties: {
    request: {
      type: "string",
      minLength: 1,
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxRequestLength,
      pattern: "\\S",
      description: "Required non-empty implementation request.",
    },
    context: {
      type: "string",
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxContextLength,
      description: "Optional bounded supporting context for planning and implementation.",
    },
    verificationTier: {
      type: "string",
      enum: [...IMPLEMENTATION_LOOP_TIERS],
      default: "gate",
      description:
        "Deterministic validation tier: focused (focusedTests), gate (fullGate), or preflight (fullGate plus surface-or-realSurface). Defaults to gate.",
    },
    maxFixAttempts: {
      type: "integer",
      minimum: IMPLEMENTATION_LOOP_LIMITS.minFixAttempts,
      maximum: IMPLEMENTATION_LOOP_LIMITS.maxFixAttempts,
      default: IMPLEMENTATION_LOOP_LIMITS.defaultFixAttempts,
      description:
        "Maximum fix attempts after failed validation or blocking review findings (0 through 5; default 2).",
    },
  },
  required: ["request"],
  additionalProperties: false,
});

const implementationLoopCheckJsonSchema = {
  ...agentCellCheckJsonSchema,
  properties: {
    ...agentCellCheckJsonSchema.properties,
    provenance: { type: "string", enum: ["runner"] },
  },
} as const;

export const implementationLoopOutput = jsonSchema<ImplementationLoopOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...IMPLEMENTATION_LOOP_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
    },
    findings: agentCellFindingsJsonSchema,
    checks: {
      type: "array",
      maxItems: IMPLEMENTATION_LOOP_LIMITS.maxChecks,
      items: implementationLoopCheckJsonSchema,
    },
    changedFiles: {
      type: "array",
      maxItems: IMPLEMENTATION_LOOP_LIMITS.maxChangedFiles,
      items: { type: "string", maxLength: IMPLEMENTATION_LOOP_LIMITS.maxChangedFileLength },
    },
  },
  required: ["status", "summary", "findings", "checks", "changedFiles"],
  additionalProperties: false,
});

export interface ImplementationLoopPlanResult extends Record<string, unknown> {
  readonly status: ImplementationLoopStatus;
  readonly summary: string;
  readonly plan: string;
}

export const implementationLoopPlanResultShape = jsonSchema<ImplementationLoopPlanResult>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...IMPLEMENTATION_LOOP_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
    },
    plan: {
      type: "string",
      minLength: 1,
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxPlanLength,
    },
  },
  required: ["status", "summary", "plan"],
  additionalProperties: false,
});

export type ImplementationLoopReviewResult = FindingReviewResult;

export const implementationLoopReviewResultShape = jsonSchema<ImplementationLoopReviewResult>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...IMPLEMENTATION_LOOP_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
    },
    findings: agentCellFindingsJsonSchema,
  },
  required: ["status", "summary", "findings"],
  additionalProperties: false,
});

export interface ImplementationLoopImplementResult extends Record<string, unknown> {
  readonly status: ImplementationLoopStatus;
  readonly summary: string;
  readonly changedFiles?: readonly string[];
}

const changedFilesJsonSchema = {
  type: "array",
  maxItems: IMPLEMENTATION_LOOP_LIMITS.maxChangedFiles,
  items: { type: "string", maxLength: IMPLEMENTATION_LOOP_LIMITS.maxChangedFileLength },
} as const;

export const implementationLoopImplementResultShape = jsonSchema<ImplementationLoopImplementResult>(
  {
    type: "object",
    properties: {
      status: { type: "string", enum: [...IMPLEMENTATION_LOOP_STATUSES] },
      summary: {
        type: "string",
        minLength: 1,
        maxLength: IMPLEMENTATION_LOOP_LIMITS.maxSummaryLength,
      },
      changedFiles: changedFilesJsonSchema,
    },
    required: ["status", "summary"],
    additionalProperties: false,
  },
);

export interface ImplementationLoopPrepared extends Record<string, unknown> {
  readonly input: NormalizedImplementationLoopInput;
  readonly projectDirectory: string;
  readonly architectureAvailability: OptionalContextAvailability;
  readonly architectureSection?: string;
  readonly verificationAvailability: OptionalContextAvailability;
  readonly verificationSection: string;
  readonly surfaceAvailability: "present" | "absent" | "degraded";
  readonly surfaceSection: string;
  readonly verification: PersistedVerificationResolution;
  readonly surface: PersistedSurfaceResolution;
}

export interface PlanPromptInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly previousFindings?: readonly AgentCellFinding[];
  readonly previousSummary?: string;
}

export interface PlanReviewPromptInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly plan: ImplementationLoopPlanResult;
}

export interface ImplementPromptInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly plan: ImplementationLoopPlanResult;
}

export interface ValidateStepInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly plan: ImplementationLoopPlanResult;
  readonly validationRound: number;
  readonly fixAttemptsUsed: number;
}

export interface ReviewPromptInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly plan: ImplementationLoopPlanResult;
  readonly validationRound: number;
  readonly fixAttemptsUsed: number;
  readonly validation: ValidationExecutionResult;
  readonly changedFiles: readonly string[];
}

export interface FixPromptInput extends Record<string, unknown> {
  readonly prepared: ImplementationLoopPrepared;
  readonly planAttempt: number;
  readonly plan: ImplementationLoopPlanResult;
  readonly validationRound: number;
  readonly attempt: number;
  readonly trigger: "validation" | "review";
  readonly validation: ValidationExecutionResult;
  readonly review?: ImplementationLoopReviewResult;
  readonly changedFiles: readonly string[];
}

export interface LoopDoneInput extends Record<string, unknown> {
  readonly status: ImplementationLoopStatus;
  readonly summary: string;
  readonly planAttempt: number;
  readonly validationRound: number;
  readonly fixAttemptsUsed: number;
  readonly reason?: string;
}
