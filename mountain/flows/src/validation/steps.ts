import { done, notify, type StepFactory, state, step } from "@trailstep/authoring";
import { VALIDATION_LIMITS } from "../shared/validation/validation.js";
import {
  VERIFICATION_CONTRACT_FAILURE_CODES,
  type VerificationContractFailure,
} from "../shared/verification-contract/verification-contract.js";
import {
  defaultValidationCwd,
  normalizeValidationInput,
  readPersistedSurfaceResolution,
  resolveValidationSurfaceContract,
  resolveValidationVerification,
} from "./contracts.js";
import { executeValidationPlan } from "./execute.js";
import { buildValidationPlan } from "./plan.js";
import {
  type PersistedSurfaceResolution,
  type PersistedValidationInput,
  type PersistedVerificationResolution,
  VALIDATION_FAILURE_CODES,
  VALIDATION_STATE_KEYS,
  type ValidationExecutionResult,
  type ValidationInput,
  type ValidationOutput,
  type ValidationPlan,
  validationFinding,
} from "./schema.js";

type NextInput = Record<string, unknown>;

function replayFinding(stepId: string, key: string): ValidationOutput["findings"][number] {
  return validationFinding(
    `${VALIDATION_FAILURE_CODES.replayStateMissing}: Step "${stepId}" is missing persisted "${key}" state on replay.`,
    {
      requiredFix: "Start a fresh validation run so each step persists its resolution and result.",
    },
  );
}

function missingVerificationResolution(): VerificationContractFailure {
  return {
    code: VERIFICATION_CONTRACT_FAILURE_CODES.stateMissing,
    message: `${VALIDATION_FAILURE_CODES.replayStateMissing}: persisted verification resolution is unavailable.`,
    details: { stepId: "plan-validation" },
    path: ".mountain/verification.json",
    stepId: "plan-validation",
  };
}

export function loadVerificationStep(
  input: ValidationInput,
): ReturnType<typeof loadVerificationStepFactory> {
  return loadVerificationStepFactory(input);
}

const loadVerificationStepFactory: StepFactory<ValidationInput, NextInput> = step({
  id: "load-verification",
  title: "Load verification contract",
})
  .display(
    ({ input }) => `Loading verification contract for tier ${(input as ValidationInput).tier}`,
  )
  .do(async (input: ValidationInput) => {
    let storedInput: PersistedValidationInput;
    if (state.isReplayingCompletedStep) {
      storedInput = (await state.get<PersistedValidationInput>(VALIDATION_STATE_KEYS.input)) ?? {
        ok: false,
        finding: replayFinding("load-verification", VALIDATION_STATE_KEYS.input),
      };
    } else {
      storedInput = normalizeValidationInput(input, defaultValidationCwd());
      await state.set(VALIDATION_STATE_KEYS.input, storedInput);
    }

    if (storedInput.ok) {
      await resolveValidationVerification(storedInput.input.targetCwd, "load-verification");
    } else if (!state.isReplayingCompletedStep) {
      await state.set(VALIDATION_STATE_KEYS.verification, {
        ok: true,
        contract: { schemaVersion: 1, source: "none", commands: {} },
      } satisfies PersistedVerificationResolution);
    }
    return loadSurfaceContractStep({});
  });

const loadSurfaceContractStep: StepFactory<NextInput, NextInput> = step({
  id: "load-surface-contract",
  title: "Load optional surface contract",
})
  .display(() => "Loading optional .mountain/validation.json surface contract")
  .do(async () => {
    const storedInput = await state.get<PersistedValidationInput>(VALIDATION_STATE_KEYS.input);
    if (!state.isReplayingCompletedStep && storedInput?.ok === false) {
      await state.set(VALIDATION_STATE_KEYS.surface, {
        ok: true,
        present: false,
      } satisfies PersistedSurfaceResolution);
      return planValidationStep({});
    }
    const targetCwd =
      storedInput?.ok === true
        ? storedInput.input.targetCwd
        : (defaultValidationCwd() ?? process.cwd());
    const surface = await resolveValidationSurfaceContract(targetCwd, "load-surface-contract");
    if (state.isReplayingCompletedStep) {
      // Replay must not re-read `.mountain/`; carry the validated persisted
      // resolution (including typed state_missing/state_invalid failures) to
      // the next step without persisting mutations.
      await state.set(VALIDATION_STATE_KEYS.surface, surface);
    }
    return planValidationStep({});
  });

const planValidationStep: StepFactory<NextInput, NextInput> = step({
  id: "plan-validation",
  title: "Plan deterministic validation",
})
  .display(({ input }) => {
    void input;
    return "Resolving deterministic validation plan";
  })
  .do(async () => {
    if (state.isReplayingCompletedStep) {
      const persistedPlan = await state.get<ValidationPlan>(VALIDATION_STATE_KEYS.plan);
      if (persistedPlan !== undefined) {
        return runValidationStep({});
      }
    }
    const storedInput = (await state.get<PersistedValidationInput>(
      VALIDATION_STATE_KEYS.input,
    )) ?? {
      ok: false,
      finding: replayFinding("plan-validation", VALIDATION_STATE_KEYS.input),
    };
    const verification = (await state.get<PersistedVerificationResolution>(
      VALIDATION_STATE_KEYS.verification,
    )) ?? {
      ok: false,
      failure: missingVerificationResolution(),
    };
    const surface = await readPersistedSurfaceResolution("plan-validation");
    const plan = await buildValidationPlan({
      input: storedInput,
      verification,
      surface,
      tmpDir: state.tmpDir,
      fallbackCwd: defaultValidationCwd(),
    });
    if (!state.isReplayingCompletedStep) {
      await state.set(VALIDATION_STATE_KEYS.plan, plan);
    }
    return runValidationStep({});
  });

const runValidationStep: StepFactory<NextInput, NextInput> = step({
  id: "run-validation",
  title: "Run deterministic validation",
})
  .display(() => "Running deterministic validation plan")
  .do(async () => {
    if (state.isReplayingCompletedStep) {
      const persistedResult = await state.get<ValidationExecutionResult>(
        VALIDATION_STATE_KEYS.result,
      );
      if (persistedResult !== undefined) {
        return reportValidationStep({});
      }
      const missing: ValidationExecutionResult = {
        checks: [],
        findings: [replayFinding("run-validation", VALIDATION_STATE_KEYS.result)],
        commands: [],
        artifacts: [],
      };
      await state.set(VALIDATION_STATE_KEYS.result, missing);
      return reportValidationStep({});
    }

    const plan = await state.get<ValidationPlan>(VALIDATION_STATE_KEYS.plan);
    let result: ValidationExecutionResult;
    if (plan === undefined) {
      result = {
        checks: [],
        findings: [replayFinding("run-validation", VALIDATION_STATE_KEYS.plan)],
        commands: [],
        artifacts: [],
      };
    } else if (plan.blockers.length > 0) {
      result = { checks: [], findings: [...plan.blockers], commands: [], artifacts: [] };
    } else {
      const verification = await state.get<PersistedVerificationResolution>(
        VALIDATION_STATE_KEYS.verification,
      );
      if (verification === undefined || !verification.ok) {
        result = {
          checks: [],
          findings: [
            validationFinding(
              `${verification?.ok === false ? verification.failure.code : VALIDATION_FAILURE_CODES.replayStateMissing}: verification contract is unavailable before execution.`,
            ),
          ],
          commands: [],
          artifacts: [],
        };
      } else if (plan.runSurface) {
        const surface = await readPersistedSurfaceResolution("run-validation");
        if (!surface.ok || !surface.present) {
          const failure = surface.ok ? undefined : surface.failure;
          result = {
            checks: [],
            findings: [
              failure === undefined
                ? validationFinding(
                    `${VALIDATION_FAILURE_CODES.surfaceContractMissing}: the validation plan requires surface execution, but the persisted surface contract is absent.`,
                    {
                      requiredFix:
                        "Fix .mountain/validation.json and start a fresh validation run so the surface contract resolves.",
                    },
                  )
                : validationFinding(`${failure.code}: ${failure.message}`, {
                    file: failure.path,
                    requiredFix:
                      "Start a fresh validation run so the surface contract resolution is persisted.",
                  }),
            ],
            commands: [],
            artifacts: [],
          };
        } else {
          result = await executeValidationPlan({
            plan,
            verification: verification.contract,
            surfaceContract: surface.contract,
          });
        }
      } else {
        result = await executeValidationPlan({
          plan,
          verification: verification.contract,
          surfaceContract: undefined,
        });
      }
    }
    await state.set(VALIDATION_STATE_KEYS.result, result);
    return reportValidationStep({});
  });

const reportValidationStep: StepFactory<NextInput, NextInput> = step({
  id: "report-validation",
  title: "Report validation result",
})
  .display(() => "Reporting validation result")
  .do(async () => {
    if (state.isReplayingCompletedStep) {
      const persistedOutput = await state.get<ValidationOutput>(VALIDATION_STATE_KEYS.output);
      if (persistedOutput !== undefined) {
        return done(persistedOutput);
      }
    }
    const result = (await state.get<ValidationExecutionResult>(VALIDATION_STATE_KEYS.result)) ?? {
      checks: [],
      findings: [replayFinding("report-validation", VALIDATION_STATE_KEYS.result)],
      commands: [],
      artifacts: [],
    };
    const findings = [...result.findings];
    if (
      result.checks.length === 0 &&
      !findings.some((finding) => finding.severity === "blocking")
    ) {
      findings.push(
        validationFinding(
          `${VALIDATION_FAILURE_CODES.noChecks}: validation produced no checks; refusing to report success.`,
          { requiredFix: "Resolve the contract/plan blockers so at least one check runs." },
        ),
      );
    }
    const blocked =
      findings.some((finding) => finding.severity === "blocking") ||
      result.checks.length === 0 ||
      result.checks.some((check) => !check.passed);
    const output: ValidationOutput = {
      status: blocked ? "blocked" : "completed",
      findings: findings.slice(0, VALIDATION_LIMITS.maxFindings),
      checks: result.checks.slice(0, VALIDATION_LIMITS.maxChecks),
      commands: result.commands,
      artifacts: result.artifacts,
    };
    if (!state.isReplayingCompletedStep) {
      await state.set(VALIDATION_STATE_KEYS.output, output);
      await notify.progress(`Validation ${output.status}`, {
        status: output.status,
        checks: output.checks.length,
        findings: output.findings.length,
      });
    }
    return done(output);
  });
