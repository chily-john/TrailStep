import { done, notify, type StepFactory, state, step } from "@trailstep/authoring";
import type { ProjectContractFailure } from "../shared/project-context/project-context.js";
import {
  defaultValidationCwd,
  normalizeValidationInput,
  readPersistedValidationProjectContracts,
  resolveValidationProjectContracts,
} from "./contracts.js";
import { executeValidationPlan } from "./execute.js";
import { buildValidationPlan } from "./plan.js";
import { VALIDATION_LIMITS } from "./runner/runner.js";
import {
  type PersistedValidationInput,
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

function contractFailureFinding(failure: ProjectContractFailure): ValidationFinding {
  const path = failure.details?.path;
  return validationFinding(`${failure.code}: ${failure.message}`, {
    ...(typeof path === "string" ? { file: path } : {}),
    requiredFix:
      "Start a fresh validation run so the project contracts snapshot is persisted and readable.",
  });
}

export function loadProjectContractsStep(
  input: ValidationInput,
): ReturnType<typeof loadProjectContractsStepFactory> {
  return loadProjectContractsStepFactory(input);
}

const loadProjectContractsStepFactory: StepFactory<ValidationInput, NextInput> = step({
  id: "load-project-contracts",
  title: "Load project contracts snapshot",
})
  .display(
    ({ input }) => `Loading project contracts snapshot for tier ${(input as ValidationInput).tier}`,
  )
  .do(async (input: ValidationInput) => {
    let storedInput: PersistedValidationInput;
    if (state.isReplayingCompletedStep) {
      storedInput = persistedInputForReplay(
        await state.get<unknown>(VALIDATION_STATE_KEYS.input),
        "load-project-contracts",
      );
      await state.set(VALIDATION_STATE_KEYS.input, storedInput);
    } else {
      storedInput = normalizeValidationInput(input, defaultValidationCwd());
      await state.set(VALIDATION_STATE_KEYS.input, storedInput);
    }

    if (storedInput.ok) {
      await resolveValidationProjectContracts(
        storedInput.input.targetCwd,
        "load-project-contracts",
      );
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
      const findings: ValidationFinding[] = [];
      if (!storedInput.ok) findings.push(storedInput.finding);
      if (!persistedPlan.ok) findings.push(persistedPlan.finding);
      if (storedInput.ok) {
        const contracts = await readPersistedValidationProjectContracts("plan-validation");
        if (!contracts.ok) findings.push(contractFailureFinding(contracts.failure));
      }
      if (findings.length > 0) {
        await state.set(VALIDATION_STATE_KEYS.result, failedValidationResult(findings));
      }
      return runValidationStep({});
    }

    const storedInput = persistedInputForReplay(
      await state.get<unknown>(VALIDATION_STATE_KEYS.input),
      "plan-validation",
    );
    let plan: ValidationPlan;
    if (!storedInput.ok) {
      plan = await buildValidationPlan({
        input: storedInput,
        tmpDir: state.tmpDir,
        fallbackCwd: defaultValidationCwd(),
      });
    } else {
      const contracts = await readPersistedValidationProjectContracts("plan-validation");
      if (!contracts.ok) {
        plan = {
          targetCwd: storedInput.input.targetCwd,
          tier: storedInput.input.tier,
          scratchDir: state.tmpDir,
          artifactsDir: undefined,
          verificationKeys: [],
          runSurface: false,
          timeoutMs: storedInput.input.timeoutMs,
          blockers: [contractFailureFinding(contracts.failure)],
        };
      } else {
        plan = await buildValidationPlan({
          input: storedInput,
          contracts: contracts.state,
          tmpDir: state.tmpDir,
          fallbackCwd: defaultValidationCwd(),
        });
      }
    }
    await state.set(VALIDATION_STATE_KEYS.plan, plan);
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
      const persistedContracts = await readPersistedValidationProjectContracts("run-validation");
      if (!persistedContracts.ok) {
        await state.set(
          VALIDATION_STATE_KEYS.result,
          failedValidationResult([contractFailureFinding(persistedContracts.failure)]),
        );
        return reportValidationStep({});
      }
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
      const persistedContracts = await readPersistedValidationProjectContracts("run-validation");
      if (!persistedContracts.ok) {
        result = failedValidationResult([contractFailureFinding(persistedContracts.failure)]);
      } else {
        const verification = persistedContracts.state.snapshot.verification;
        const surface = persistedContracts.state.snapshot.surface;
        if (!verification.ok) {
          result = failedValidationResult([
            validationFinding(`${verification.failure.code}: ${verification.failure.message}`, {
              ...(verification.failure.path === undefined
                ? {}
                : { file: verification.failure.path }),
            }),
          ]);
        } else if (plan.runSurface) {
          if (!surface.ok) {
            result = failedValidationResult([
              validationFinding(`${surface.failure.code}: ${surface.failure.message}`, {
                ...(surface.failure.path === undefined ? {} : { file: surface.failure.path }),
                requiredFix:
                  "Fix .mountain/validation.json and start a fresh validation run so the surface contract resolves.",
              }),
            ]);
          } else if (!surface.present) {
            result = failedValidationResult([
              validationFinding(
                `${VALIDATION_FAILURE_CODES.surfaceContractMissing}: the validation plan requires surface execution, but the persisted surface contract is absent.`,
                {
                  requiredFix:
                    "Fix .mountain/validation.json and start a fresh validation run so the surface contract resolves.",
                },
              ),
            ]);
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
    if (storedInput.ok && planRead.ok) {
      const contracts = await readPersistedValidationProjectContracts("report-validation");
      if (!contracts.ok) replayFindings.push(contractFailureFinding(contracts.failure));
    }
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
