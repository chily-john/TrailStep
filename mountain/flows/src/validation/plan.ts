import type {
  PersistedProjectContractState,
  SurfaceContractResolution,
} from "../shared/project-context/project-context.js";
import type { VerificationCommandKey } from "../shared/verification-contract/verification-contract.js";
import { resolveContainedPathReal } from "./runner/runner.js";
import {
  type PersistedValidationInput,
  VALIDATION_FAILURE_CODES,
  type ValidationFinding,
  type ValidationPlan,
  type ValidationTier,
  validationFinding,
} from "./schema.js";

export interface BuildValidationPlanOptions {
  readonly input: PersistedValidationInput;
  /** The single persisted project-contracts state; plan consumes its snapshot when input is valid. */
  readonly contracts?: PersistedProjectContractState;
  readonly tmpDir: string | undefined;
  readonly fallbackCwd: string | undefined;
}

function blockerFromContractFailure(
  code: string,
  message: string,
  file: string,
  requiredFix: string,
): ValidationFinding {
  return validationFinding(`${code}: ${message}`, { file, requiredFix });
}

function tierKeys(
  tier: ValidationTier,
  surface: SurfaceContractResolution,
): {
  readonly keys: VerificationCommandKey[];
  readonly runSurface: boolean;
} {
  const surfacePresent = surface.ok && surface.present;
  if (tier === "focused") {
    return { keys: ["focusedTests"], runSurface: false };
  }
  if (tier === "gate") {
    return { keys: ["fullGate"], runSurface: false };
  }
  if (tier === "surface") {
    return surfacePresent
      ? { keys: [], runSurface: true }
      : { keys: ["realSurface"], runSurface: false };
  }
  return surfacePresent
    ? { keys: ["fullGate"], runSurface: true }
    : { keys: ["fullGate", "realSurface"], runSurface: false };
}

/**
 * Resolves one deterministic validation plan for a tier. Input, contract and
 * surface blockers are recorded on the plan; empty contracts and missing
 * tier commands are blocked explicitly rather than treated as vacuous passes.
 */
export async function buildValidationPlan(
  options: BuildValidationPlanOptions,
): Promise<ValidationPlan> {
  const { input, contracts, tmpDir, fallbackCwd } = options;
  if (!input.ok) {
    return {
      targetCwd: fallbackCwd ?? process.cwd(),
      tier: "focused",
      scratchDir: tmpDir,
      artifactsDir: undefined,
      verificationKeys: [],
      runSurface: false,
      timeoutMs: undefined,
      blockers: [input.finding],
    };
  }
  if (contracts === undefined) {
    return {
      targetCwd: input.input.targetCwd,
      tier: input.input.tier,
      scratchDir: tmpDir,
      artifactsDir: undefined,
      verificationKeys: [],
      runSurface: false,
      timeoutMs: input.input.timeoutMs,
      blockers: [
        validationFinding(
          "project_contracts_state_missing: the project contracts snapshot was unavailable when planning validation.",
          {
            requiredFix:
              "Start a fresh validation run so the project contracts snapshot is persisted before planning.",
          },
        ),
      ],
    };
  }
  const verification = contracts.snapshot.verification;
  const surface = contracts.snapshot.surface;

  const normalized = input.input;
  const blockers: ValidationFinding[] = [];
  if (!verification.ok) {
    blockers.push(
      blockerFromContractFailure(
        verification.failure.code,
        verification.failure.message,
        verification.failure.path,
        "Fix .mountain/verification.json or remove it so the package.json script fallback applies.",
      ),
    );
  }
  if (!surface.ok) {
    blockers.push(
      blockerFromContractFailure(
        surface.failure.code,
        surface.failure.message,
        surface.failure.path,
        "Fix or remove .mountain/validation.json so the tier fails closed cleanly.",
      ),
    );
  }

  const contract = verification.ok ? verification.contract : undefined;
  const commandKeys =
    contract === undefined ? [] : (Object.keys(contract.commands) as VerificationCommandKey[]);
  if (contract !== undefined && commandKeys.length === 0) {
    blockers.push(
      validationFinding(
        `${VALIDATION_FAILURE_CODES.contractEmpty}: the resolved verification contract has no commands (source "${contract.source}"); refusing to treat an empty contract as a pass.`,
        {
          file: ".mountain/verification.json",
          requiredFix:
            "Declare .mountain/verification.json commands or add root package.json scripts matching the verification fallback categories.",
        },
      ),
    );
  }

  const { keys: requestedKeys, runSurface: requestedSurface } = tierKeys(normalized.tier, surface);
  const verificationKeys: VerificationCommandKey[] = [];
  if (contract !== undefined && commandKeys.length > 0) {
    for (const key of requestedKeys) {
      if (contract.commands[key] === undefined) {
        blockers.push(
          validationFinding(
            `${VALIDATION_FAILURE_CODES.commandUnavailable}: tier "${normalized.tier}" requires verification command "${key}", but the resolved contract has no "commands.${key}".`,
            {
              file: ".mountain/verification.json",
              requiredFix: `Declare commands.${key} in .mountain/verification.json or provide a matching root package.json script.`,
            },
          ),
        );
        continue;
      }
      verificationKeys.push(key);
    }
  }

  const runSurface = requestedSurface && surface.ok && surface.present;
  if (!surface.ok) {
    // A malformed surface contract fails closed; never fall back silently.
    if (normalized.tier === "surface" || normalized.tier === "preflight") {
      blockers.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.commandUnavailable}: surface validation cannot run because .mountain/validation.json is invalid.`,
          {
            file: ".mountain/validation.json",
            requiredFix: "Fix the malformed surface contract before rerunning the surface tier.",
          },
        ),
      );
    }
  }

  let artifactsDir: string | undefined;
  if (normalized.artifactsDir !== undefined) {
    if (tmpDir === undefined) {
      blockers.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.tmpDirUnavailable}: artifactsDir override requires a run-local tmpDir, but state.tmpDir is unavailable.`,
          { requiredFix: "Run validation inside a TrailStep run so the run tmp directory exists." },
        ),
      );
    } else {
      const contained = await resolveContainedPathReal(tmpDir, normalized.artifactsDir, [tmpDir]);
      if (contained === undefined) {
        blockers.push(
          validationFinding(
            `${VALIDATION_FAILURE_CODES.artifactsDirOutsideTmp}: artifactsDir "${normalized.artifactsDir}" resolves outside the run tmp directory (including symlink escapes).`,
            {
              requiredFix:
                "Supply an artifactsDir inside the run tmp directory or omit it to use the default run-local artifacts path.",
            },
          ),
        );
      } else {
        artifactsDir = contained;
      }
    }
  }

  if ((runSurface || normalized.artifactsDir !== undefined) && tmpDir === undefined) {
    if (
      !blockers.some((entry) => entry.summary.includes(VALIDATION_FAILURE_CODES.tmpDirUnavailable))
    ) {
      blockers.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.tmpDirUnavailable}: surface validation requires a run-local tmpDir, but state.tmpDir is unavailable.`,
          { requiredFix: "Run validation inside a TrailStep run so the run tmp directory exists." },
        ),
      );
    }
  }

  const contractUsable = verification.ok;
  return {
    targetCwd: normalized.targetCwd,
    tier: normalized.tier,
    scratchDir: tmpDir,
    artifactsDir,
    verificationKeys: contractUsable && blockers.length === 0 ? verificationKeys : [],
    runSurface: contractUsable && blockers.length === 0 && runSurface,
    timeoutMs: normalized.timeoutMs,
    blockers,
  };
}
