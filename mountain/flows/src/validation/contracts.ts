import { resolve } from "node:path";
import { state } from "@trailstep/authoring";
import {
  loadSurfaceContract,
  surfaceContractStateMissingFailure,
  validatePersistedSurfaceResolution,
} from "../shared/surface-contract/surface-contract.js";
import { VALIDATION_LIMITS } from "../shared/validation/validation.js";
import {
  loadVerificationContract,
  VERIFICATION_CONTRACT_FAILURE_CODES,
  validatePersistedVerificationContract,
} from "../shared/verification-contract/verification-contract.js";
import {
  type PersistedSurfaceResolution,
  type PersistedValidationInput,
  type PersistedVerificationResolution,
  VALIDATION_FAILURE_CODES,
  VALIDATION_STATE_KEYS,
  VALIDATION_TIERS,
  type ValidationTier,
  validationFinding,
} from "./schema.js";

const MAX_PATH_LENGTH = 4_096;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidInput(summary: string, requiredFix?: string): PersistedValidationInput {
  return {
    ok: false,
    finding: validationFinding(`${VALIDATION_FAILURE_CODES.invalidInput}: ${summary}`, {
      ...(requiredFix === undefined ? {} : { requiredFix }),
    }),
  };
}

export function defaultValidationCwd(): string | undefined {
  return state.projectCwd ?? state.executionCwd ?? state.cwd;
}

/**
 * Validates and normalizes workflow input. Bounds are enforced here even when
 * the runtime's input schema is bypassed, and an invalid value returns a
 * typed blocked finding instead of starting command execution.
 */
export function normalizeValidationInput(
  raw: unknown,
  fallbackCwd: string | undefined,
): PersistedValidationInput {
  if (!isPlainObject(raw)) {
    return invalidInput("input must be an object with a tier.", "Pass { tier } as a JSON object.");
  }
  const tier = raw.tier;
  if (typeof tier !== "string" || !(VALIDATION_TIERS as readonly string[]).includes(tier)) {
    return invalidInput(
      `tier must be one of ${VALIDATION_TIERS.join(", ")}.`,
      "Set tier to focused, gate, surface, or preflight.",
    );
  }
  const base = fallbackCwd ?? process.cwd();
  let targetCwd = base;
  if (raw.targetCwd !== undefined) {
    if (
      typeof raw.targetCwd !== "string" ||
      raw.targetCwd.trim().length === 0 ||
      raw.targetCwd.length > MAX_PATH_LENGTH
    ) {
      return invalidInput(
        "targetCwd must be a non-empty path string within the length bound.",
        "Omit targetCwd or supply a valid project/cwd path.",
      );
    }
    targetCwd = resolve(base, raw.targetCwd);
  }
  let artifactsDir: string | undefined;
  if (raw.artifactsDir !== undefined) {
    if (
      typeof raw.artifactsDir !== "string" ||
      raw.artifactsDir.trim().length === 0 ||
      raw.artifactsDir.length > MAX_PATH_LENGTH
    ) {
      return invalidInput(
        "artifactsDir must be a non-empty path string within the length bound.",
        "Omit artifactsDir or supply a path inside the run tmp directory.",
      );
    }
    artifactsDir = raw.artifactsDir;
  }
  let timeoutMs: number | undefined;
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs <= 0 ||
      raw.timeoutMs > VALIDATION_LIMITS.maxTimeoutMs
    ) {
      return invalidInput(
        `timeoutMs must be an integer between 1 and ${VALIDATION_LIMITS.maxTimeoutMs}.`,
        `Omit timeoutMs or supply a value up to ${VALIDATION_LIMITS.maxTimeoutMs}ms.`,
      );
    }
    timeoutMs = raw.timeoutMs;
  }
  return {
    ok: true,
    input: {
      targetCwd,
      tier: tier as ValidationTier,
      ...(artifactsDir === undefined ? {} : { artifactsDir }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  };
}

/**
 * Resolves the verification contract for validation. On completed-step replay
 * it reads only the persisted resolution and never re-reads `.mountain/` or
 * `package.json`; a missing/corrupt persisted value fails closed as a typed
 * blocking resolution.
 */
export async function resolveValidationVerification(
  projectDirectory: string,
  stepId: string,
): Promise<PersistedVerificationResolution> {
  if (state.isReplayingCompletedStep) {
    const persisted = await state.get<unknown>(VALIDATION_STATE_KEYS.verification);
    if (persisted === undefined) {
      return {
        ok: false,
        failure: {
          code: VERIFICATION_CONTRACT_FAILURE_CODES.stateMissing,
          message: `${VALIDATION_FAILURE_CODES.replayStateMissing}: verification contract resolution is missing from durable state (step "${stepId}").`,
          details: { stepId, missingKeys: [VALIDATION_STATE_KEYS.verification] },
          path: ".mountain/verification.json",
          stepId,
        },
      };
    }
    const record = isPlainObject(persisted) ? persisted : undefined;
    if (record?.ok === false && isPlainObject(record.failure)) {
      return persisted as PersistedVerificationResolution;
    }
    const validated = validatePersistedVerificationContract(
      record?.ok === true ? record.contract : persisted,
      stepId,
    );
    if (!validated.ok) {
      return { ok: false, failure: validated.failure };
    }
    return { ok: true, contract: validated.contract };
  }

  const resolved = await loadVerificationContract({ projectDirectory, stepId });
  const stored: PersistedVerificationResolution = resolved.ok
    ? { ok: true, contract: resolved.contract }
    : { ok: false, failure: resolved.failure };
  await state.set(VALIDATION_STATE_KEYS.verification, stored);
  return stored;
}

/**
 * Loads the optional `.mountain/validation.json` surface contract. A missing
 * contract is `{ ok: true, present: false }`; malformed content fails closed.
 * Replay reads only the persisted resolution.
 */
export async function readPersistedSurfaceResolution(
  stepId: string,
): Promise<PersistedSurfaceResolution> {
  const persisted = await state.get<unknown>(VALIDATION_STATE_KEYS.surface);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: surfaceContractStateMissingFailure({
        stepId,
        missingKeys: [VALIDATION_STATE_KEYS.surface],
      }),
    };
  }
  const validated = validatePersistedSurfaceResolution(persisted, stepId);
  if (!validated.ok) {
    return { ok: false, failure: validated.failure };
  }
  return validated.resolution;
}

export async function resolveValidationSurfaceContract(
  projectDirectory: string,
  stepId: string,
): Promise<PersistedSurfaceResolution> {
  if (state.isReplayingCompletedStep) {
    return await readPersistedSurfaceResolution(stepId);
  }

  const resolved = await loadSurfaceContract({ projectDirectory, stepId });
  await state.set(VALIDATION_STATE_KEYS.surface, resolved);
  return resolved;
}
