import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { notify } from "@trailstep/authoring";
import {
  COMMAND_CHECK_LIMITS,
  runCommandCheck,
  truncateCommandOutput,
} from "../shared/command-checks/command-checks.js";
import type { SurfaceContractDocument } from "../shared/surface-contract/surface-contract.js";
import type { SurfaceCommandRecord, SurfaceFinding } from "../shared/validation/validation.js";
import { clipOutput, runSurfacePlan, VALIDATION_LIMITS } from "../shared/validation/validation.js";
import type { ResolvedVerificationContract } from "../shared/verification-contract/verification-contract.js";
import {
  VALIDATION_CHECK_COMMAND_MAX_LENGTH,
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

function clipCommand(command: string): string {
  return command.length <= VALIDATION_CHECK_COMMAND_MAX_LENGTH
    ? command
    : command.slice(0, VALIDATION_CHECK_COMMAND_MAX_LENGTH);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failedVerificationFinding(
  key: string,
  command: string,
  result: Awaited<ReturnType<typeof runCommandCheck>>,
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
      try {
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(artifact.path, destination);
        finalPath = destination;
      } catch (error) {
        options.findings.push(
          validationFinding(
            `Failed to copy surface artifact "${artifact.name}" to artifactsDir: ${errorMessage(error)}.`,
            { requiredFix: "Check the run tmpDir permissions and artifactsDir containment." },
          ),
        );
        continue;
      }
    }
    const stored: ValidationArtifact = {
      name: artifact.name,
      path: finalPath,
      ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
    };
    result.push(stored);
    try {
      await notify.artifact(stored.name, {
        path: stored.path,
        ...(stored.mediaType === undefined ? {} : { mediaType: stored.mediaType }),
      });
    } catch (error) {
      options.findings.push(
        validationFinding(
          `Failed to notify surface artifact "${stored.name}": ${errorMessage(error)}.`,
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

  for (const key of plan.verificationKeys) {
    const command = options.verification.commands[key];
    if (command === undefined) {
      findings.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.commandUnavailable}: verification command "${key}" is unavailable.`,
          { requiredFix: `Declare commands.${key} in .mountain/verification.json.` },
        ),
      );
      continue;
    }
    const result = await runCommandCheck({
      command,
      cwd: plan.targetCwd,
      timeoutMs: plan.timeoutMs ?? COMMAND_CHECK_LIMITS.verifyTimeoutMs,
    });
    const outputText = result.output ?? result.detail ?? result.reason ?? "";
    const excerpt = truncateCommandOutput(outputText, VALIDATION_CHECK_EXCERPT_MAX_LENGTH);
    checks.push({
      command: clipCommand(command),
      passed: result.passed,
      provenance: "runner",
      ...(excerpt.length === 0 ? {} : { outputExcerpt: excerpt }),
    });
    commands.push({
      source: "verification",
      key,
      command,
      cwd: plan.targetCwd,
      passed: result.passed,
      classification: result.classification,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      ...(excerpt.length === 0 ? {} : { outputExcerpt: excerpt }),
    });
    if (!result.passed) {
      findings.push(failedVerificationFinding(key, command, result));
    }
  }

  if (plan.runSurface && options.surfaceContract !== undefined && plan.scratchDir !== undefined) {
    const notified: {
      readonly name: string;
      readonly path: string;
      readonly mediaType?: string;
    }[] = [];
    try {
      const surfaceResult = await runSurfacePlan({
        projectRoot: plan.targetCwd,
        scratchDir: plan.scratchDir,
        contract: options.surfaceContract,
        ...(plan.timeoutMs === undefined ? {} : { limits: { defaultTimeoutMs: plan.timeoutMs } }),
        notifyArtifact: (name, artifact) => {
          notified.push({
            name,
            path: artifact.path,
            ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
          });
        },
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
