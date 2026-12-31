import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { notify } from "@trailstep/authoring";
import {
  COMMAND_CHECK_LIMITS,
  type CommandCheckResult,
} from "../shared/command-checks/command-checks.js";
import type { SurfaceContractDocument } from "../shared/project-context/surface-contract/surface-contract.js";
import {
  type ResolvedVerificationContract,
  runDeterministicVerificationCommands,
} from "../shared/verification-contract/verification-contract.js";
import type { SurfaceCommandRecord, SurfaceFinding } from "./runner/runner.js";
import {
  CLEANUP_TIMEOUT_MS,
  clipOutput,
  runSurfacePlan,
  VALIDATION_LIMITS,
  withCleanupTimeout,
} from "./runner/runner.js";
import {
  VALIDATION_CHECK_EXCERPT_MAX_LENGTH,
  VALIDATION_FAILURE_CODES,
  type ValidationArtifact,
  type ValidationCheck,
  type ValidationCommandRecord,
  type ValidationExecutionResult,
  type ValidationFinding,
  type ValidationPlan,
  validationFinding,
} from "./schema.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failedVerificationFinding(
  key: string,
  command: string,
  result: CommandCheckResult,
): ValidationFinding {
  let summary: string;
  if (result.classification === "skipped") {
    summary = `Verification command "${key}" was skipped: ${result.reason ?? "policy rejection"}.`;
  } else if (result.classification === "vacuous") {
    summary = `Verification command "${key}" was vacuous (ran no tests) and is not a pass.`;
  } else if (result.reason === "timeout") {
    summary = `Verification command "${key}" timed out: ${result.detail ?? "timeout"}.`;
  } else {
    summary = `Verification command "${key}" failed: ${result.detail ?? "nonzero exit"}.`;
  }
  return validationFinding(summary, { requiredFix: `Run and fix: ${command}` });
}

function mapSurfaceFinding(finding: SurfaceFinding): ValidationFinding {
  return validationFinding(finding.summary, {
    ...(finding.file === undefined ? {} : { file: finding.file }),
    ...(finding.requiredFix === undefined ? {} : { requiredFix: finding.requiredFix }),
  });
}

function mapSurfaceCommand(record: SurfaceCommandRecord): ValidationCommandRecord {
  return { ...record, source: "surface" };
}

function artifactDestination(root: string, name: string): string {
  const segments = name
    .split(/[\\/:]+/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  return join(root, ...(segments.length === 0 ? ["artifact"] : segments));
}

async function persistSurfaceArtifacts(options: {
  readonly artifacts: readonly ValidationArtifact[];
  readonly overrideDir: string | undefined;
  readonly findings: ValidationFinding[];
}): Promise<ValidationArtifact[]> {
  const result: ValidationArtifact[] = [];
  for (const artifact of options.artifacts) {
    let finalPath = artifact.path;
    if (options.overrideDir !== undefined) {
      const destination = artifactDestination(options.overrideDir, artifact.name);
      const copied = await withCleanupTimeout(
        (async () => {
          await mkdir(dirname(destination), { recursive: true });
          await copyFile(artifact.path, destination);
        })(),
        CLEANUP_TIMEOUT_MS,
      );
      if (copied.status === "rejected") {
        options.findings.push(
          validationFinding(
            `Failed to copy surface artifact "${artifact.name}" to artifactsDir: ${errorMessage(copied.reason)}.`,
            { requiredFix: "Check the run tmpDir permissions and artifactsDir containment." },
          ),
        );
        continue;
      }
      if (copied.status === "timedOut") {
        options.findings.push(
          validationFinding(
            `Timed out copying surface artifact "${artifact.name}" to artifactsDir after ${CLEANUP_TIMEOUT_MS}ms.`,
            { requiredFix: "Check the run tmpDir permissions and artifactsDir containment." },
          ),
        );
        continue;
      }
      finalPath = destination;
    }
    const stored: ValidationArtifact = {
      name: artifact.name,
      path: finalPath,
      ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
    };
    result.push(stored);
    const notified = await withCleanupTimeout(
      Promise.resolve().then(() =>
        notify.artifact(stored.name, {
          path: stored.path,
          ...(stored.mediaType === undefined ? {} : { mediaType: stored.mediaType }),
        }),
      ),
      CLEANUP_TIMEOUT_MS,
    );
    if (notified.status === "rejected") {
      options.findings.push(
        validationFinding(
          `Failed to notify surface artifact "${stored.name}": ${errorMessage(notified.reason)}.`,
        ),
      );
      break;
    }
    if (notified.status === "timedOut") {
      options.findings.push(
        validationFinding(
          `Timed out notifying surface artifact "${stored.name}" after ${CLEANUP_TIMEOUT_MS}ms.`,
        ),
      );
      break;
    }
  }
  return result;
}

export interface ExecuteValidationPlanOptions {
  readonly plan: ValidationPlan;
  readonly verification: ResolvedVerificationContract;
  readonly surfaceContract: SurfaceContractDocument | undefined;
}

/**
 * Executes the deterministic validation plan: verification commands through
 * the shared command-check runner and the surface contract through the shared
 * surface runner. Every command check carries runner provenance and every
 * failed, vacuous, skipped, timed-out or empty outcome produces a blocker.
 */
export async function executeValidationPlan(
  options: ExecuteValidationPlanOptions,
): Promise<ValidationExecutionResult> {
  const { plan } = options;
  if (plan.blockers.length > 0) {
    return {
      checks: [],
      findings: [...plan.blockers],
      commands: [],
      artifacts: [],
    };
  }

  const checks: ValidationCheck[] = [];
  const findings: ValidationFinding[] = [];
  const commands: ValidationCommandRecord[] = [];
  const artifacts: ValidationArtifact[] = [];

  const verificationOutcomes = await runDeterministicVerificationCommands({
    verification: options.verification,
    keys: plan.verificationKeys,
    cwd: plan.targetCwd,
    timeoutMs: plan.timeoutMs ?? COMMAND_CHECK_LIMITS.verifyTimeoutMs,
  });
  for (const outcome of verificationOutcomes) {
    if (outcome.status !== "executed") {
      findings.push(
        validationFinding(
          outcome.status === "excluded"
            ? `${VALIDATION_FAILURE_CODES.commandUnavailable}: verification command "${outcome.key}" is excluded from deterministic verification and was not executed.`
            : `${VALIDATION_FAILURE_CODES.commandUnavailable}: verification command "${outcome.key}" is unavailable.`,
          {
            requiredFix:
              outcome.status === "excluded"
                ? `Use a deterministic verification key (edit, focusedTests, fullGate, or realSurface); ${outcome.key} is a writing key excluded from deterministic validation.`
                : `Declare commands.${outcome.key} in .mountain/verification.json.`,
          },
        ),
      );
      continue;
    }
    const { key, command, result, check } = outcome;
    checks.push(check);
    commands.push({
      source: "verification",
      key,
      command,
      cwd: plan.targetCwd,
      passed: result.passed,
      classification: result.classification,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      ...(check.outputExcerpt === undefined ? {} : { outputExcerpt: check.outputExcerpt }),
    });
    if (!result.passed) {
      findings.push(failedVerificationFinding(key, command, result));
    }
  }

  if (plan.runSurface) {
    if (options.surfaceContract === undefined || plan.scratchDir === undefined) {
      findings.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.surfaceContractMissing}: the validation plan requires surface execution, but the resolved surface contract or run scratch directory is unavailable.`,
          {
            requiredFix:
              "Fix .mountain/validation.json or rerun validation inside a TrailStep run so the surface contract and run tmpDir resolve.",
          },
        ),
      );
    } else {
      try {
        const surfaceResult = await runSurfacePlan({
          projectRoot: plan.targetCwd,
          scratchDir: plan.scratchDir,
          contract: options.surfaceContract,
          ...(plan.timeoutMs === undefined ? {} : { limits: { defaultTimeoutMs: plan.timeoutMs } }),
        });
        checks.push(...surfaceResult.checks);
        findings.push(...surfaceResult.findings.map(mapSurfaceFinding));
        commands.push(...surfaceResult.commands.map(mapSurfaceCommand));
        artifacts.push(
          ...(await persistSurfaceArtifacts({
            artifacts: surfaceResult.artifacts,
            overrideDir: plan.artifactsDir,
            findings,
          })),
        );
        // Surface checks already carry runner provenance; ensure every surfaced
        // check is bounded to the shared contract.
        for (let index = 0; index < checks.length; index += 1) {
          const check = checks[index];
          if (check !== undefined && check.outputExcerpt !== undefined) {
            const clipped = clipOutput(check.outputExcerpt, VALIDATION_CHECK_EXCERPT_MAX_LENGTH);
            if (clipped !== check.outputExcerpt) {
              checks[index] = { ...check, outputExcerpt: clipped };
            }
          }
        }
      } catch (error) {
        findings.push(
          validationFinding(`Surface validation failed: ${errorMessage(error)}.`, {
            requiredFix: "Inspect the surface contract and rerun the surface tier.",
          }),
        );
      }
    }
  }

  if (checks.length === 0 && !findings.some((finding) => finding.severity === "blocking")) {
    findings.push(
      validationFinding(
        `${VALIDATION_FAILURE_CODES.noChecks}: validation produced no checks; refusing to report success.`,
        { requiredFix: "Resolve the contract/plan blockers so at least one check runs." },
      ),
    );
  }

  return {
    checks: checks.slice(0, VALIDATION_LIMITS.maxChecks),
    findings: findings.slice(0, VALIDATION_LIMITS.maxFindings),
    commands,
    artifacts,
  };
}
