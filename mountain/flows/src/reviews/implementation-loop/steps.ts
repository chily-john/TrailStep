import {
  type ContinuationResult,
  done,
  fail,
  globalState,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import { loadOptionalProjectContext } from "../../shared/project-context/project-context.js";
import {
  buildValidationPlan,
  executeValidationPlan,
  normalizeValidationInput,
  type PersistedVerificationResolution,
  resolveValidationSurfaceContract,
  resolveValidationVerification,
  type ValidationExecutionResult,
} from "../../validation/validation.js";
import {
  boundSummary,
  ensureValidationChecksFinding,
  failedValidationSummary,
  normalizeImplementResult,
  normalizePlanResult,
  normalizeReviewResult,
  normalizeValidationChecks,
  parseInputResult,
  replayMissingValidationResult,
  surfaceResolutionSection,
  validatePersistedImplementationLoopPrepared,
  validationResultPassed,
} from "./normalize.js";
import {
  implementationLoopFixPrompt,
  implementationLoopImplementPrompt,
  implementationLoopPlanPrompt,
  implementationLoopPlanReviewPrompt,
  implementationLoopReviewPrompt,
} from "./prompts.js";
import {
  aggregateChangedFiles,
  aggregateFindings,
  isValidationExecutionResult,
  readLatestReview,
  readLatestValidationResult,
} from "./records.js";
import {
  type FixPromptInput,
  IMPLEMENTATION_LOOP_FAILURE_CODES,
  IMPLEMENTATION_LOOP_LIMITS,
  IMPLEMENTATION_LOOP_STATE_KEYS,
  type ImplementationLoopImplementResult,
  type ImplementationLoopInput,
  type ImplementationLoopOutput,
  type ImplementationLoopPlanResult,
  type ImplementationLoopPrepared,
  type ImplementationLoopReviewResult,
  type ImplementPromptInput,
  implementationLoopImplementResultShape,
  implementationLoopPlanResultShape,
  implementationLoopReviewResultShape,
  type LoopDoneInput,
  type PlanPromptInput,
  type PlanReviewPromptInput,
  type ReviewPromptInput,
  type ValidateStepInput,
} from "./schema.js";

async function readPrepared(): Promise<
  | { readonly ok: true; readonly prepared: ImplementationLoopPrepared }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    }
> {
  const persisted = await globalState.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.prepared);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: {
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.stateMissing,
        message:
          "Step prepare-loop is replaying a completed run, but its persisted prepared context is missing. Start a fresh run so prepare-loop can rebuild the context.",
        details: { stepId: "prepare-loop", missingKey: IMPLEMENTATION_LOOP_STATE_KEYS.prepared },
      },
    };
  }
  const validated = validatePersistedImplementationLoopPrepared(persisted);
  if (!validated.ok || validated.value === undefined) {
    return {
      ok: false,
      failure: {
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.stateInvalid,
        message: `Step prepare-loop has a corrupt persisted prepared context (${validated.reason ?? "invalid"}). Start a fresh run so prepare-loop can rebuild the context.`,
        details: { stepId: "prepare-loop", reason: validated.reason },
      },
    };
  }
  return { ok: true, prepared: validated.value };
}

export function prepareLoopStep(
  input: ImplementationLoopInput,
): ReturnType<typeof prepareLoopStepFactory> {
  return prepareLoopStepFactory(input);
}

const prepareLoopStepFactory = step({
  id: "prepare-loop",
  title: "Prepare implementation loop context",
})
  .display(() => "Preparing implementation loop request and optional project context")
  .do(async (input: ImplementationLoopInput): Promise<ContinuationResult> => {
    if (state.isReplayingCompletedStep) {
      const persisted = await readPrepared();
      if (!persisted.ok) {
        return fail(persisted.failure);
      }
      return planStep({
        prepared: persisted.prepared,
        planAttempt: 1,
      });
    }

    const normalized = parseInputResult(input);
    if (!normalized.ok) {
      return fail(normalized.failure);
    }
    if (normalized.input.request.length === 0) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidInput,
        message: "implementationLoop request must be a non-empty string.",
        details: { field: "request" },
      });
    }

    const projectDirectory = state.projectCwd ?? state.executionCwd ?? state.cwd ?? process.cwd();
    const optional = await loadOptionalProjectContext({
      projectDirectory,
      stepId: "prepare-loop",
    });
    const verification: PersistedVerificationResolution = await resolveValidationVerification(
      projectDirectory,
      "prepare-loop",
    );
    const surface = await resolveValidationSurfaceContract(projectDirectory, "prepare-loop");
    const renderedSurface = surfaceResolutionSection(surface);
    const prepared: ImplementationLoopPrepared = {
      input: normalized.input,
      projectDirectory,
      architectureAvailability: optional.architecture.availability,
      ...(optional.architecture.section === undefined
        ? {}
        : { architectureSection: optional.architecture.section }),
      verificationAvailability: optional.verification.availability,
      verificationSection: optional.verification.section,
      surfaceAvailability: renderedSurface.availability,
      surfaceSection: renderedSurface.section,
      verification,
      surface,
    };
    await globalState.set(IMPLEMENTATION_LOOP_STATE_KEYS.prepared, prepared);
    return planStep({ prepared, planAttempt: 1 });
  });

const planStep: StepFactory<PlanPromptInput, ImplementationLoopPlanResult> = step({
  id: "plan",
  title: "Plan implementation",
})
  .display(({ input }) => `Planning implementation (attempt ${input.planAttempt})`)
  .prompt<PlanPromptInput, ImplementationLoopPlanResult>(implementationLoopPlanPrompt, {
    agent: "planner",
    mode: "working",
    output: implementationLoopPlanResultShape,
  })
  .display(({ output }) => output.summary)
  .do(async (output, input) => {
    const result = normalizePlanResult(output);
    if (result === undefined) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidOutput,
        message: "The planner returned an invalid plan result.",
        details: { stepId: "plan", attempt: input.planAttempt },
      });
    }
    await globalState.set(IMPLEMENTATION_LOOP_STATE_KEYS.plan(input.planAttempt), result);
    if (result.status === "blocked") {
      return loopDoneStep({
        status: "blocked",
        summary: result.summary,
        reason: "Planner returned blocked.",
        planAttempt: input.planAttempt,
        validationRound: 0,
        fixAttemptsUsed: 0,
      });
    }
    return planReviewStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: result,
    });
  });

const planReviewStep: StepFactory<PlanReviewPromptInput, ImplementationLoopReviewResult> = step({
  id: "plan-review",
  title: "Review implementation plan",
})
  .display(({ input }) => `Reviewing implementation plan (attempt ${input.planAttempt})`)
  .prompt<PlanReviewPromptInput, ImplementationLoopReviewResult>(
    implementationLoopPlanReviewPrompt,
    {
      agent: "reviewer",
      mode: "working",
      output: implementationLoopReviewResultShape,
    },
  )
  .display(({ output }) => output.summary)
  .do(async (output, input) => {
    const result = normalizeReviewResult(output);
    if (result === undefined) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidOutput,
        message: "The plan reviewer returned an invalid review result.",
        details: { stepId: "plan-review", attempt: input.planAttempt },
      });
    }
    await globalState.set(IMPLEMENTATION_LOOP_STATE_KEYS.planReview(input.planAttempt), result);
    if (result.status === "blocked") {
      return loopDoneStep({
        status: "blocked",
        summary: result.summary,
        reason: "Plan review returned blocked.",
        planAttempt: input.planAttempt,
        validationRound: 0,
        fixAttemptsUsed: 0,
      });
    }
    const blocking = result.findings.filter((finding) => finding.severity === "blocking");
    if (blocking.length > 0) {
      if (input.planAttempt < IMPLEMENTATION_LOOP_LIMITS.maxPlanAttempts) {
        return planStep({
          prepared: input.prepared,
          planAttempt: input.planAttempt + 1,
          previousFindings: result.findings,
          previousSummary: result.summary,
        });
      }
      return loopDoneStep({
        status: "blocked",
        summary: `Plan review still has blocking findings after ${input.planAttempt} plan attempt(s): ${blocking[0]?.summary ?? "blocking finding"}`,
        reason: "Plan review blocking findings were not resolved within the bounded plan revision.",
        planAttempt: input.planAttempt,
        validationRound: 0,
        fixAttemptsUsed: 0,
      });
    }
    return implementStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
    });
  });

const implementStep: StepFactory<ImplementPromptInput, ImplementationLoopImplementResult> = step({
  id: "implement",
  title: "Implement approved plan",
})
  .display(({ input }) => {
    const typed = input as ImplementPromptInput;
    return `Implementing approved plan for: ${typed.prepared.input.request}`;
  })
  .prompt<ImplementPromptInput, ImplementationLoopImplementResult>(
    implementationLoopImplementPrompt,
    {
      agent: "loopImplementer",
      mode: "working",
      output: implementationLoopImplementResultShape,
    },
  )
  .display(({ output }) => output.summary)
  .do(async (output, input) => {
    const result = normalizeImplementResult(output);
    if (result === undefined) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidOutput,
        message: "The implementer returned an invalid result.",
        details: { stepId: "implement", attempt: input.planAttempt },
      });
    }
    await globalState.set(IMPLEMENTATION_LOOP_STATE_KEYS.implement(input.planAttempt), result);
    if (result.status === "blocked") {
      return loopDoneStep({
        status: "blocked",
        summary: result.summary,
        reason: "Implementer returned blocked.",
        planAttempt: input.planAttempt,
        validationRound: 0,
        fixAttemptsUsed: 0,
      });
    }
    return validateStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
      validationRound: 1,
      fixAttemptsUsed: 0,
    });
  });

const validateStep: StepFactory<ValidateStepInput, ValidateStepInput> = step({
  id: "validate",
  title: "Run deterministic validation",
})
  .display(({ input }) => {
    const typed = input as ValidateStepInput;
    return `Running deterministic validation for round ${typed.validationRound} (tier ${typed.prepared.input.verificationTier})`;
  })
  .do(async (input: ValidateStepInput): Promise<ContinuationResult> => {
    let result: ValidationExecutionResult;
    if (state.isReplayingCompletedStep) {
      const persisted = await globalState.get<unknown>(
        IMPLEMENTATION_LOOP_STATE_KEYS.validation(input.validationRound),
      );
      if (!isValidationExecutionResult(persisted)) {
        return replayMissingValidationRoute(input);
      }
      result = persisted;
    } else {
      const normalized = normalizeValidationInput(
        {
          tier: input.prepared.input.verificationTier,
          targetCwd: input.prepared.projectDirectory,
        },
        input.prepared.projectDirectory,
      );
      const plan = await buildValidationPlan({
        input: normalized,
        verification: input.prepared.verification,
        surface: input.prepared.surface,
        tmpDir: state.tmpDir,
        fallbackCwd: input.prepared.projectDirectory,
      });
      const verificationContract = input.prepared.verification.ok
        ? input.prepared.verification.contract
        : { schemaVersion: 1 as const, source: "none" as const, commands: {} };
      const surfaceContract =
        input.prepared.surface.ok && input.prepared.surface.present
          ? input.prepared.surface.contract
          : undefined;
      const executed = await executeValidationPlan({
        plan,
        verification: verificationContract,
        surfaceContract,
      });
      result = ensureValidationChecksFinding(executed);
      await globalState.set(
        IMPLEMENTATION_LOOP_STATE_KEYS.validation(input.validationRound),
        result,
      );
      const route = !validationResultPassed(result)
        ? input.fixAttemptsUsed < input.prepared.input.maxFixAttempts
          ? "fix"
          : "blocked"
        : "review";
      await globalState.set(
        IMPLEMENTATION_LOOP_STATE_KEYS.validationRoute(input.validationRound),
        route,
      );
    }

    if (!validationResultPassed(result)) {
      const reason = failedValidationSummary(result);
      if (input.fixAttemptsUsed < input.prepared.input.maxFixAttempts) {
        const latestReview = await readLatestReview(input.validationRound - 1);
        return fixStep({
          prepared: input.prepared,
          planAttempt: input.planAttempt,
          plan: input.plan,
          validationRound: input.validationRound,
          attempt: input.fixAttemptsUsed + 1,
          trigger: "validation",
          validation: result,
          ...(latestReview === undefined ? {} : { review: latestReview }),
          changedFiles: await aggregateChangedFiles(input.planAttempt, input.fixAttemptsUsed),
        });
      }
      return loopDoneStep({
        status: "blocked",
        summary: `Implementation blocked: deterministic validation failed (round ${input.validationRound}) with no fix attempts remaining. ${reason}`,
        reason,
        planAttempt: input.planAttempt,
        validationRound: input.validationRound,
        fixAttemptsUsed: input.fixAttemptsUsed,
      });
    }

    return reviewStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
      validationRound: input.validationRound,
      fixAttemptsUsed: input.fixAttemptsUsed,
      validation: result,
      changedFiles: await aggregateChangedFiles(input.planAttempt, input.fixAttemptsUsed),
    });
  });

const reviewStep: StepFactory<ReviewPromptInput, ImplementationLoopReviewResult> = step({
  id: "review",
  title: "Review implementation",
})
  .display(({ input }) => `Reviewing implementation round ${input.validationRound}`)
  .prompt<ReviewPromptInput, ImplementationLoopReviewResult>(implementationLoopReviewPrompt, {
    agent: "reviewer",
    mode: "working",
    output: implementationLoopReviewResultShape,
  })
  .display(({ output }) => output.summary)
  .do(async (output, input) => {
    const result = normalizeReviewResult(output);
    if (result === undefined) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidOutput,
        message: "The reviewer returned an invalid review result.",
        details: { stepId: "review", round: input.validationRound },
      });
    }
    await state.set(IMPLEMENTATION_LOOP_STATE_KEYS.review(input.validationRound), result);
    if (result.status === "blocked") {
      return loopDoneStep({
        status: "blocked",
        summary: result.summary,
        reason: "Reviewer returned blocked.",
        planAttempt: input.planAttempt,
        validationRound: input.validationRound,
        fixAttemptsUsed: input.fixAttemptsUsed,
      });
    }
    const blocking = result.findings.filter((finding) => finding.severity === "blocking");
    if (blocking.length > 0) {
      if (input.fixAttemptsUsed < input.prepared.input.maxFixAttempts) {
        return fixStep({
          prepared: input.prepared,
          planAttempt: input.planAttempt,
          plan: input.plan,
          validationRound: input.validationRound,
          attempt: input.fixAttemptsUsed + 1,
          trigger: "review",
          validation: input.validation,
          review: result,
          changedFiles: input.changedFiles,
        });
      }
      return loopDoneStep({
        status: "blocked",
        summary: `Implementation blocked: review still has blocking findings (${blocking[0]?.summary ?? "blocking finding"}) with no fix attempts remaining.`,
        reason: "Review blocking findings were not resolved within maxFixAttempts.",
        planAttempt: input.planAttempt,
        validationRound: input.validationRound,
        fixAttemptsUsed: input.fixAttemptsUsed,
      });
    }
    return loopDoneStep({
      status: "completed",
      summary: result.summary,
      planAttempt: input.planAttempt,
      validationRound: input.validationRound,
      fixAttemptsUsed: input.fixAttemptsUsed,
    });
  });

const fixStep: StepFactory<FixPromptInput, ImplementationLoopImplementResult> = step({
  id: "fix",
  title: "Fix blocking failures",
})
  .display(({ input }) => `Running fix attempt ${input.attempt} after ${input.trigger} failure`)
  .prompt<FixPromptInput, ImplementationLoopImplementResult>(implementationLoopFixPrompt, {
    agent: "loopImplementer",
    mode: "working",
    output: implementationLoopImplementResultShape,
  })
  .display(({ output }) => output.summary)
  .do(async (output, input) => {
    const result = normalizeImplementResult(output);
    if (result === undefined) {
      return fail({
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.invalidOutput,
        message: "The fix implementer returned an invalid result.",
        details: { stepId: "fix", attempt: input.attempt },
      });
    }
    await globalState.set(IMPLEMENTATION_LOOP_STATE_KEYS.fix(input.attempt), result);
    if (result.status === "blocked") {
      return loopDoneStep({
        status: "blocked",
        summary: result.summary,
        reason: "Fix implementer returned blocked.",
        planAttempt: input.planAttempt,
        validationRound: input.validationRound,
        fixAttemptsUsed: input.attempt,
      });
    }
    return validateStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
      validationRound: input.validationRound + 1,
      fixAttemptsUsed: input.attempt,
    });
  });

const loopDoneStep: StepFactory<LoopDoneInput, LoopDoneInput> = step({
  id: "done",
  title: "Report implementation loop result",
})
  .display(({ input }) => `Reporting implementation loop ${(input as LoopDoneInput).status}`)
  .do(async (input) => {
    const latestValidation = await readLatestValidationResult(input.validationRound);
    const validationGap =
      input.status === "completed" &&
      (latestValidation === undefined || !validationResultPassed(latestValidation));
    const effectiveInput: LoopDoneInput = validationGap
      ? {
          ...input,
          status: "blocked",
          reason:
            latestValidation === undefined
              ? `${IMPLEMENTATION_LOOP_FAILURE_CODES.validationReplayMissing}: the deterministic validation result for round ${input.validationRound} is missing or corrupt; refusing to report completed.`
              : `Deterministic validation did not pass for round ${input.validationRound}; refusing to report completed.`,
        }
      : input;
    const findings = await aggregateFindings(effectiveInput);
    const checks = normalizeValidationChecks(latestValidation?.checks);
    const changedFiles = await aggregateChangedFiles(input.planAttempt, input.fixAttemptsUsed);
    const summary = boundSummary(
      effectiveInput.summary.trim().length > 0
        ? effectiveInput.summary
        : `Implementation loop finished with status ${effectiveInput.status}.`,
    );
    const output: ImplementationLoopOutput = {
      status: effectiveInput.status,
      summary,
      findings,
      checks,
      changedFiles,
    };
    await state.set(IMPLEMENTATION_LOOP_STATE_KEYS.output, output);
    return done(output, {
      message: boundSummary(`Implementation loop ${output.status}: ${output.summary}`),
    });
  });

async function replayMissingValidationRoute(input: ValidateStepInput): Promise<ContinuationResult> {
  const persistedRoute = await globalState.get<unknown>(
    IMPLEMENTATION_LOOP_STATE_KEYS.validationRoute(input.validationRound),
  );
  const replayResult = replayMissingValidationResult(input.validationRound);
  const changedFiles = await aggregateChangedFiles(input.planAttempt, input.fixAttemptsUsed);
  if (persistedRoute === "review") {
    return reviewStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
      validationRound: input.validationRound,
      fixAttemptsUsed: input.fixAttemptsUsed,
      validation: replayResult,
      changedFiles,
    });
  }
  if (persistedRoute === "fix" && input.fixAttemptsUsed < input.prepared.input.maxFixAttempts) {
    const latestReview = await readLatestReview(input.validationRound - 1);
    return fixStep({
      prepared: input.prepared,
      planAttempt: input.planAttempt,
      plan: input.plan,
      validationRound: input.validationRound,
      attempt: input.fixAttemptsUsed + 1,
      trigger: "validation",
      validation: replayResult,
      ...(latestReview === undefined ? {} : { review: latestReview }),
      changedFiles,
    });
  }
  return loopDoneStep({
    status: "blocked",
    summary: `Implementation blocked: deterministic validation result for round ${input.validationRound} is missing on replay.`,
    reason: `${IMPLEMENTATION_LOOP_FAILURE_CODES.validationReplayMissing}: the persisted deterministic validation result for round ${input.validationRound} is missing on replay; refusing to re-read the project or report success.`,
    planAttempt: input.planAttempt,
    validationRound: input.validationRound,
    fixAttemptsUsed: input.fixAttemptsUsed,
  });
}
