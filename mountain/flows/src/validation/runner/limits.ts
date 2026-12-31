import { SURFACE_CONTRACT_LIMITS } from "../../shared/project-context/surface-contract/surface-contract.js";

/** Fixed runner limits; caller-provided limits may only tighten them. */
export const VALIDATION_LIMITS = {
  defaultTimeoutMs: SURFACE_CONTRACT_LIMITS.defaultTimeoutMs,
  maxTimeoutMs: SURFACE_CONTRACT_LIMITS.maxTimeoutMs,
  outputExcerptLimit: SURFACE_CONTRACT_LIMITS.outputExcerptLimit,
  maxChecks: SURFACE_CONTRACT_LIMITS.maxChecks,
  maxFindings: SURFACE_CONTRACT_LIMITS.maxFindings,
  checkCommandMaxLength: 500,
  findingSummaryMaxLength: 500,
  findingRequiredFixMaxLength: 1_000,
  pollIntervalMs: 50,
  probeTimeoutMs: 1_000,
} as const;

export interface SurfaceValidationLimits {
  readonly maxChecks?: number;
  readonly maxFindings?: number;
  readonly outputExcerptLimit?: number;
  readonly defaultTimeoutMs?: number;
}

export interface ResolvedSurfaceValidationLimits {
  readonly maxChecks: number;
  readonly maxFindings: number;
  readonly outputExcerptLimit: number;
  readonly defaultTimeoutMs: number;
}

function clampPositive(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(value), max);
}

export function resolveValidationLimits(
  limits: SurfaceValidationLimits | undefined,
): ResolvedSurfaceValidationLimits {
  return {
    maxChecks: clampPositive(
      limits?.maxChecks,
      VALIDATION_LIMITS.maxChecks,
      VALIDATION_LIMITS.maxChecks,
    ),
    maxFindings: clampPositive(
      limits?.maxFindings,
      VALIDATION_LIMITS.maxFindings,
      VALIDATION_LIMITS.maxFindings,
    ),
    outputExcerptLimit: clampPositive(
      limits?.outputExcerptLimit,
      VALIDATION_LIMITS.outputExcerptLimit,
      VALIDATION_LIMITS.outputExcerptLimit,
    ),
    defaultTimeoutMs: clampPositive(
      limits?.defaultTimeoutMs,
      VALIDATION_LIMITS.defaultTimeoutMs,
      VALIDATION_LIMITS.maxTimeoutMs,
    ),
  };
}
