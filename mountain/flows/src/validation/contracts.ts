import { resolve } from "node:path";
import { state } from "@trailstep/authoring";
import {
  type PersistedProjectContractState,
  type ProjectContractFailure,
  projectContractStateMissingFailure,
  resolveProjectContracts,
  validatePersistedProjectContractState,
} from "../shared/project-context/project-context.js";
import { VALIDATION_LIMITS } from "./runner/runner.js";
import {
  type PersistedValidationInput,
  VALIDATION_FAILURE_CODES,
  VALIDATION_PATH_MAX_LENGTH,
  VALIDATION_STATE_KEYS,
  VALIDATION_TIERS,
  type ValidationTier,
  validationFinding,
} from "./schema.js";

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
      raw.targetCwd.length > VALIDATION_PATH_MAX_LENGTH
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
      raw.artifactsDir.length > VALIDATION_PATH_MAX_LENGTH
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

export type ValidationProjectContractsRead =
  | { readonly ok: true; readonly state: PersistedProjectContractState }
  | { readonly ok: false; readonly failure: ProjectContractFailure };

/**
 * Reads the single persisted project-contracts state on completed-step replay.
 * It never re-reads `.mountain/` or `package.json`; a missing key yields
 * `project_contracts_state_missing` and a corrupt value yields
 * `project_contracts_state_invalid`, both naming `validation.contracts`.
 */
export async function readPersistedValidationProjectContracts(
  stepId: string,
): Promise<ValidationProjectContractsRead> {
  const persisted = await state.get<unknown>(VALIDATION_STATE_KEYS.contracts);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: projectContractStateMissingFailure({
        stepId,
        missingKeys: [VALIDATION_STATE_KEYS.contracts],
      }),
    };
  }
  const validated = validatePersistedProjectContractState(persisted, "validation", stepId);
  if (!validated.ok) {
    return {
      ok: false,
      failure: {
        ...validated.failure,
        message: `${validated.failure.message} Persisted key: ${VALIDATION_STATE_KEYS.contracts}.`,
        details: {
          ...validated.failure.details,
          key: VALIDATION_STATE_KEYS.contracts,
        },
      },
    };
  }
  return { ok: true, state: validated.state };
}

/**
 * Resolves the single validation project-contracts snapshot (verification
 * resolution + optional surface contract) and persists it under
 * `validation.contracts`. On completed-step replay it reads only that persisted
 * state.
 */
export async function resolveValidationProjectContracts(
  projectDirectory: string,
  stepId: string,
): Promise<ValidationProjectContractsRead> {
  if (state.isReplayingCompletedStep) {
    return await readPersistedValidationProjectContracts(stepId);
  }
  const resolved = await resolveProjectContracts({
    consumer: "validation",
    projectDirectory,
    stepId,
  });
  if (!resolved.ok) {
    return { ok: false, failure: resolved.failure };
  }
  await state.set(VALIDATION_STATE_KEYS.contracts, resolved.state);
  return { ok: true, state: resolved.state };
}
