import { done, notify, type StepFactory, state, step } from "@trailstep/authoring";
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
import { VALIDATION_LIMITS } from "./runner/runner.js";
import {
  type PersistedSurfaceResolution,
  type PersistedValidationInput,
  type PersistedVerificationResolution,
  VALIDATION_FAILURE_CODES,
  VALIDATION_STATE_KEYS,
  type ValidationExecutionResult,
  type ValidationFinding,
  type ValidationInput,
  type ValidationOutput,
  type ValidationPlan,
  validatePersistedValidationInput,
  validatePersistedValidationPlan,
  validatePersistedValidationResult,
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

function replayInvalidFinding(
  stepId: string,
  key: string,
  reason: string,
): ValidationOutput["findings"][number] {
  return validationFinding(
    `${VALIDATION_FAILURE_CODES.replayStateInvalid}: Step "${stepId}" has a corrupt persisted "${key}" state (${reason}).`,
    {
      requiredFix:
        "Start a fresh validation run so each step persists its validated input, plan and result.",
    },
  );
}

function persistedInputForReplay(value: unknown, stepId: string): PersistedValidationInput {
  if (value === undefined) {
    return { ok: false, finding: replayFinding(stepId, VALIDATION_STATE_KEYS.input) };
  }
  const validated = validatePersistedValidationInput(value);
  if (!validated.valid) {
    return {
      ok: false,
      finding: replayInvalidFinding(stepId, VALIDATION_STATE_KEYS.input, validated.reason),
    };
  }
  return validated.value;
}

type ReplayPlanRead =
  | { readonly ok: true; readonly plan: ValidationPlan }
  | { readonly ok: false; readonly finding: ValidationFinding };

function persistedPlanForReplay(value: unknown): ReplayPlanRead {
  if (value === undefined) {
    return { ok: false, finding: replayFinding("plan-validation", VALIDATION_STATE_KEYS.plan) };
  }
  const validated = validatePersistedValidationPlan(value);
  if (!validated.valid) {
    return {
      ok: false,
      finding: replayInvalidFinding(
        "plan-validation",
        VALIDATION_STATE_KEYS.plan,
        validated.reason,
      ),
    };
  }
  return { ok: true, plan: validated.value };
}

function failedValidationResult(findings: readonly ValidationFinding[]): ValidationExecutionResult {
  return { checks: [], findings: [...findings], commands: [], artifacts: [] };
}

function surfaceFailureFinding(surface: PersistedSurfaceResolution): ValidationFinding | undefined {
  if (surface.ok) return undefined;
  return validationFinding(`${surface.failure.code}: ${surface.failure.message}`, {
    ...(surface.failure.path === undefined ? {} : { file: surface.failure.path }),
    requiredFix: "Start a fresh validation run so the surface contract resolution is persisted.",
  });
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
      storedInput = persistedInputForReplay(
        await state.get<unknown>(VALIDATION_STATE_KEYS.input),
        "load-verification",
      );
      await state.set(VALIDATION_STATE_KEYS.input, storedInput);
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
    const rawStoredInput = await state.get<unknown>(VALIDATION_STATE_KEYS.input);
    const storedInput = persistedInputForReplay(rawStoredInput, "load-surface-contract");
    await state.set(VALIDATION_STATE_KEYS.input, storedInput);
    if (storedInput?.ok === false) {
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
      const storedInput = persistedInputForReplay(
        await state.get<unknown>(VALIDATION_STATE_KEYS.input),
        "plan-validation",
      );
      await state.set(VALIDATION_STATE_KEYS.input, storedInput);
      const persistedPlan = persistedPlanForReplay(
        await state.get<unknown>(VALIDATION_STATE_KEYS.plan),
      );
      const surface = await readPersistedSurfaceResolution("plan-validation");
      const surfaceFinding = surfaceFailureFinding(surface);
      if (!storedInput.ok || !persistedPlan.ok || surfaceFinding !== undefined) {
        const findings: ValidationFinding[] = [];
        if (!storedInput.ok) findings.push(storedInput.finding);
        if (!persistedPlan.ok) findings.push(persistedPlan.finding);
        if (surfaceFinding !== undefined) findings.push(surfaceFinding);
        await state.set(VALIDATION_STATE_KEYS.result, failedValidationResult(findings));
      }
      return runValidationStep({});
    }
    const storedInput = persistedInputForReplay(
      await state.get<unknown>(VALIDATION_STATE_KEYS.input),
      "plan-validation",
    );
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
    const storedInput = persistedInputForReplay(
      await state.get<unknown>(VALIDATION_STATE_KEYS.input),
      "run-validation",
    );
    if (!storedInput.ok) {
      await state.set(VALIDATION_STATE_KEYS.result, failedValidationResult([storedInput.finding]));
      return reportValidationStep({});
    }
    const planRead = persistedPlanForReplay(await state.get<unknown>(VALIDATION_STATE_KEYS.plan));
    if (!planRead.ok) {
      await state.set(VALIDATION_STATE_KEYS.result, failedValidationResult([planRead.finding]));
      return reportValidationStep({});
    }
    if (state.isReplayingCompletedStep) {
      const persistedResult = await state.get<unknown>(VALIDATION_STATE_KEYS.result);
      if (persistedResult !== undefined) {
        const validated = validatePersistedValidationResult(persistedResult);
        if (validated.valid) {
          return reportValidationStep({});
        }
        await state.set(
          VALIDATION_STATE_KEYS.result,
          failedValidationResult([
            replayInvalidFinding("run-validation", VALIDATION_STATE_KEYS.result, validated.reason),
          ]),
        );
        return reportValidationStep({});
      }
      await state.set(
        VALIDATION_STATE_KEYS.result,
        failedValidationResult([replayFinding("run-validation", VALIDATION_STATE_KEYS.result)]),
      );
      return reportValidationStep({});
    }

    const plan = planRead.plan;
    let result: ValidationExecutionResult;
    if (plan.blockers.length > 0) {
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
    const storedInput = persistedInputForReplay(
      await state.get<unknown>(VALIDATION_STATE_KEYS.input),
      "report-validation",
    );
    const planRead = persistedPlanForReplay(await state.get<unknown>(VALIDATION_STATE_KEYS.plan));
    const replayFindings: ValidationFinding[] = [];
    if (!storedInput.ok) replayFindings.push(storedInput.finding);
    if (!planRead.ok) replayFindings.push(planRead.finding);
    let result: ValidationExecutionResult;
    if (replayFindings.length > 0) {
      result = failedValidationResult(replayFindings);
    } else {
      const persistedResult = await state.get<unknown>(VALIDATION_STATE_KEYS.result);
      if (persistedResult === undefined) {
        result = failedValidationResult([
          replayFinding("report-validation", VALIDATION_STATE_KEYS.result),
        ]);
      } else {
        const validated = validatePersistedValidationResult(persistedResult);
        result = validated.valid
          ? validated.value
          : failedValidationResult([
              replayInvalidFinding(
                "report-validation",
                VALIDATION_STATE_KEYS.result,
                validated.reason,
              ),
            ]);
      }
    }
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
