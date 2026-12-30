import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type {
  ProviderHygieneArgs,
  TrailStepAgentTarget,
  TrailStepProviderFollowUpManifest,
  TrailStepProviderHooksManifest,
  TrailStepProviderManifest,
  TrailStepProviderWorkingManifest,
  WorkflowAgentThinking,
} from "../../../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Event } from "../../../../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import type {
  AgentProgressTracker,
  WorkingAgentProcessRunner,
} from "../../../../../../contracts/process/process.types.js";
import { errorMessage, type PlainObject } from "../../../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../../../authoring/step/step.js";
import type { SpawnRetryPolicy } from "../../../../../providers/targeting/targeting.js";
import { sleep, spawnRetryDelayMs } from "../../../../../providers/targeting/targeting.js";
import { createEvent } from "../../../../../run-store/events/events.js";
import { throwIfSignalAborted } from "../../../../cancellation/cancellation.js";
import {
  createSpawnFailureScope,
  dispatchProvenanceFields,
  type SpawnFailureScope,
} from "../../../../dispatch-provenance/dispatch-provenance.js";
import { renderCustomProviderArgs } from "../../../agent-process/agent-process.js";
import type { WorkingAgentFiles } from "../../../step-agent-files/step-agent-files.js";
import { readWorkingAgentOutput } from "../../../step-agent-output/step-agent-output.js";
import { appendAttemptLog, appendStderrArtifact } from "../../attempts/attempts.js";
import {
  detectProviderRateLimit,
  isProviderRateLimitFailure,
  providerRateLimitFailure,
  workingAgentAbortError,
} from "../../failures/failures.js";
import { defaultManifestWorkingArgs } from "./manifest-working-args.js";
import { resolveManifestWorkingChildEnv } from "./manifest-working-child-env.js";
import { writeCapturedStdoutOutput } from "./manifest-working-output.js";
import { writeFormatPhasePrompt, writeWorkPhasePrompt } from "./manifest-working-prompts.js";
import {
  isSignalAborted,
  markPostPhase1Failure,
  outputFileSize,
  readPhase1Tail,
  resolveManifestWorkingCwd,
  resolveManifestWorkingEnv,
  spawnFormatWithTransientRetry,
  spawnManifestPhase,
  tailString,
  writePhaseUsageFile,
} from "./manifest-working-spawn.js";

const MAX_FORMAT_ATTEMPTS = 3;
/** Bytes of the work report scanned for a provider rate-limit error. */
const RATE_LIMIT_SCAN_CHARS = 8_000;
/**
 * Two-phase (Architecture B) execution for manifests with `followUp.supported`.
 *
 * Phase 1 runs the worker against a work-only prompt and captures its raw
 * report to `files.workFile`. Phase 2 is a pinned same-session follow-up that
 * reformats the report to the strict output schema and is the only phase that
 * writes `files.outputFile`. Format failures retry Phase 2 only — the worker
 * (Phase 1) is never re-run — up to `MAX_FORMAT_ATTEMPTS` attempts in the
 * same session before an `agent_target_failed` error is raised.
 */
export async function runTwoPhaseManifestWorking<TOutput extends PlainObject>(context: {
  readonly options: {
    readonly step: AgentStepRequestConfig<PlainObject, TOutput>;
    readonly cwd: string;
    readonly tmpDir?: string;
    readonly runner?: WorkingAgentProcessRunner;
    /** Environment consulted for Windows PATH resolution. */
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly target: TrailStepAgentTarget;
    readonly files: WorkingAgentFiles;
    readonly renderedPrompt: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly progress?: AgentProgressTracker;
    readonly emit: (event: Event) => Promise<void>;
    readonly runId: string;
    readonly workflowId: string;
  } & { readonly providerStderrMode?: "mirror" | "capture" };
  readonly manifest: TrailStepProviderManifest;
  readonly working: TrailStepProviderWorkingManifest;
  readonly followUp: TrailStepProviderFollowUpManifest;
  readonly extractOutputHook?: TrailStepProviderHooksManifest["extractOutput"];
  readonly thinking?: WorkflowAgentThinking;
  readonly model?: string;
  readonly hygieneArgs: ProviderHygieneArgs;
  readonly spawnRetry: SpawnRetryPolicy;
  readonly timeoutMs?: number;
  /** 1-based position of this target in the fallback chain (A2b). */
  readonly targetOrdinal: number;
  /** 1-based process-level spawn retry for the work phase (A2b). */
  readonly workSpawnTry: number;
  /** Explicit A2b dispatch context for provenance on working-agent events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Borrowed ephemeral failure-correlation parent (owned by the command). */
  readonly spawnFailureScope?: SpawnFailureScope;
}): Promise<TOutput> {
  const { options, working, followUp } = context;
  const { files, step, target } = options;
  const providerCwd = resolveManifestWorkingCwd(options.cwd, context.manifest);
  const providerEnv = resolveManifestWorkingEnv(options.env, context.manifest);
  const childEnv = resolveManifestWorkingChildEnv(options.env, providerEnv, options.tmpDir);
  const spawnRetry = context.spawnRetry;
  const dispatchProvenance = context.dispatchProvenance;
  const parentScope = context.spawnFailureScope;
  const sessionId = randomUUID();
  const captureStdout = working.output?.style !== "provider-output-file";
  // One step timeout governs both phases. Track a deadline and hand each
  // spawn only its remaining share so retries can never overrun the step.
  // Phase 1 is additionally capped to leave a reserve for formatting, other-
  // wise a slow work phase could starve Phase 2 down to a zero budget.
  // When no timeout is configured, pass undefined through (no deadline/budget).
  const timeoutMs = options.timeoutMs;
  const stepDeadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
  const remainingMs = (): number | undefined =>
    stepDeadline === undefined ? undefined : stepDeadline - Date.now();
  const formatReserveMs =
    timeoutMs === undefined
      ? undefined
      : Math.min(30_000, Math.max(10_000, Math.floor(timeoutMs / 5)));
  const phase1BudgetMs =
    timeoutMs === undefined ? undefined : Math.max(1_000, timeoutMs - (formatReserveMs ?? 0));

  // Fail fast when a supported follow-up has no resumeArgs (Phase 2 could never run).
  const resumeArgs = followUp.resumeArgs;
  if (resumeArgs === undefined) {
    throw new TrailStepFailureError({
      code: "agent_provider_invalid",
      message: `Working agent step ${step.id} target '${target.provider}' declares followUp.supported without followUp.resumeArgs for the format phase.`,
      details: { provider: target.provider },
    });
  }

  // Phase 1: overwrite the front-loaded prompt with the work-only prompt.
  await writeWorkPhasePrompt({
    promptFile: files.promptFile,
    renderedPrompt: options.renderedPrompt,
    ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
  });
  const phase1Template =
    working.args ??
    defaultManifestWorkingArgs({
      manifest: context.manifest,
      promptFile: files.promptFile,
      outputFile: files.workFile,
      model: context.model,
      thinking: context.thinking,
    });
  const phase1Args = renderCustomProviderArgs({
    argv: phase1Template,
    values: {
      promptFile: files.promptFile,
      outputFile: files.workFile,
      sessionId,
      ...(context.model === undefined ? {} : { model: context.model }),
      ...(context.thinking === undefined ? {} : { thinking: context.thinking }),
      ...context.hygieneArgs,
    },
    errorCode: "agent_provider_invalid",
    commandDescription: "Manifest working provider command",
  });
  if (
    followUp.sessionIdFlag !== undefined &&
    !phase1Template.some((arg) => arg.includes("{{sessionId}}"))
  ) {
    phase1Args.push(followUp.sessionIdFlag, sessionId);
  }
  throwIfSignalAborted(options.signal);
  const spawnedEvent = createEvent({
    runId: options.runId,
    workflowId: options.workflowId,
    stepId: step.id,
    type: "agent.spawned",
    payload: {
      provider: target.provider,
      model: context.model,
      phase: "work",
      sessionId,
      promptFile: files.promptFile,
      outputFile: files.workFile,
      ...dispatchProvenanceFields(dispatchProvenance, {
        targetOrdinal: context.targetOrdinal,
        workSpawnTry: context.workSpawnTry,
      }),
    },
  });
  await options.emit(spawnedEvent);
  const workSpawnEventId = spawnedEvent.id;
  await options.emit(
    createEvent({
      runId: options.runId,
      workflowId: options.workflowId,
      stepId: step.id,
      type: "agent.promptSent",
      payload: {
        phase: "work",
        promptFile: files.promptFile,
        sessionId,
        ...dispatchProvenanceFields(dispatchProvenance, {
          targetOrdinal: context.targetOrdinal,
          workSpawnTry: context.workSpawnTry,
          spawnEventId: workSpawnEventId,
        }),
      },
    }),
  );
  let phase1Result: Awaited<ReturnType<typeof spawnManifestPhase>>;
  let phase1Tail: string;
  // Owned work-dispatch child, created after the spawn/prompt emits so
  // pre-spawn emit failures stay uncorrelated. Closed in finally; terminal
  // work failures forward to the command-owned parent before close.
  const workScope = createSpawnFailureScope();
  try {
    phase1Result = await spawnManifestPhase({
      phase: "work",
      stepId: step.id,
      provider: target.provider,
      command: working.command ?? "",
      args: phase1Args,
      cwd: providerCwd,
      model: context.model,
      promptFile: files.promptFile,
      outputFile: files.workFile,
      stdio: captureStdout ? "pipe" : "inherit",
      runner: options.runner,
      providerStderrMode: options.providerStderrMode,
      env: childEnv ?? providerEnv ?? options.env,
      ...(childEnv === undefined ? {} : { childEnv }),
      signal: options.signal,
      timeoutMs: phase1BudgetMs,
      ...(options.progress === undefined ? {} : { progress: options.progress }),
    });

    if (phase1Result.exitCode !== 0) {
      const stderrTail = tailString(phase1Result.stderr);
      await appendStderrArtifact(
        files.stderrFile,
        { phase: "work", exitCode: phase1Result.exitCode },
        phase1Result.stderr,
      );
      throw new TrailStepFailureError({
        code: "agent_provider_failed",
        message: `Working agent step ${step.id} target '${target.provider}' exited with code ${phase1Result.exitCode}.`,
        details: {
          phase: "work",
          exitCode: phase1Result.exitCode,
          provider: working.command,
          target: target.provider,
          ...(context.model === undefined ? {} : { model: context.model }),
          ...(stderrTail === undefined ? {} : { stderrTail }),
        },
      });
    }

    if (captureStdout) {
      // Raw work report: deliberately no JSON parsing here.
      await writeFile(files.workFile, phase1Result.stdout ?? "", "utf8");
    }
    phase1Tail = await readPhase1Tail(files.workFile, RATE_LIMIT_SCAN_CHARS);
    // A rate limit can arrive as the provider's "answer" (pi writes a JSONL
    // transcript whose stopReason is "error"; Claude writes is_error). Retrying
    // the format phase against that transcript can only reproduce the limit, so
    // surface it as the transient provider failure it is and let the dispatch
    // loop pause and retry the target instead of spending the format budget.
    const workRateLimit =
      detectProviderRateLimit(phase1Tail) ??
      detectProviderRateLimit(phase1Result.stderr, { rawErrorChannel: true });
    if (workRateLimit !== undefined) {
      throw providerRateLimitFailure({
        stepId: step.id,
        target: target.provider,
        phase: "work",
        attempts: 1,
        detail: workRateLimit,
        provider: working.command ?? target.provider,
        sessionId,
        ...(context.model === undefined ? {} : { model: context.model }),
      });
    }
    await writePhaseUsageFile({
      usageFile: files.usageFile,
      sessionId,
      provider: target.provider,
      model: context.model,
    });
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: step.id,
        type: "agent.outputReceived",
        payload: {
          phase: "work",
          sessionId,
          outputFile: files.workFile,
          outputSize: await outputFileSize(files.workFile),
          valid: true,
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal: context.targetOrdinal,
            workSpawnTry: context.workSpawnTry,
            spawnEventId: workSpawnEventId,
          }),
        },
      }),
    );
  } catch (error) {
    // Link every work-phase failure to its actual `agent.spawned` event via
    // the ephemeral side channel so outer seams can reference it without
    // replacing the thrown value or touching failure.details.
    workScope.record(error, workSpawnEventId);
    parentScope?.forward(error, workScope);
    throw error;
  } finally {
    workScope.close();
  }

  // After Phase 1, failures are format-phase terminal: never restart work.
  try {
    // Phase 2: pinned same-session format follow-up.
    const phase2Args = renderCustomProviderArgs({
      argv: resumeArgs,
      values: {
        sessionId,
        promptFile: files.repairPromptFile,
        outputFile: files.outputFile,
        ...(context.model === undefined ? {} : { model: context.model }),
        ...(context.thinking === undefined ? {} : { thinking: context.thinking }),
        ...context.hygieneArgs,
      },
      errorCode: "agent_provider_invalid",
      commandDescription: "Manifest follow-up resume command",
    });

    const validationDiagnostics: string[] = [];
    let formatFailureMessage = "";
    let lastFormatSpawnEventId: string | undefined;

    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: step.id,
        type: "agent.outputRequested",
        payload: {
          phase: "format",
          sessionId,
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal: context.targetOrdinal,
          }),
        },
      }),
    );
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: step.id,
        type: "agent.sessionResumed",
        payload: {
          sessionId,
          phase: "format",
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal: context.targetOrdinal,
          }),
        },
      }),
    );

    let rateLimitTries = 0;
    let nextFormatSpawnTry = 1;
    for (let attempt = 1; attempt <= MAX_FORMAT_ATTEMPTS; ) {
      const attemptBudgetMs = remainingMs();
      if (attemptBudgetMs !== undefined && attemptBudgetMs <= 0) {
        throw new TrailStepFailureError({
          code: "agent_provider_timeout",
          message: `Working agent step ${step.id} target '${target.provider}' timed out after ${options.timeoutMs}ms before format attempt ${attempt}.`,
          details: {
            phase: "format",
            attempt,
            sessionId,
            target: target.provider,
            ...(context.model === undefined ? {} : { model: context.model }),
            timeoutMs: options.timeoutMs,
          },
        });
      }
      await writeFormatPhasePrompt({
        repairPromptFile: files.repairPromptFile,
        outputSchema: step.output.jsonSchema,
        ...(attempt === 1 ? {} : { validationError: formatFailureMessage }),
      });
      const {
        result: phase2Result,
        spawnEventId: formatSpawnEventId,
        spawnTry: formatSpawnTry,
      } = await spawnFormatWithTransientRetry({
        stepId: step.id,
        target,
        command: working.command ?? "",
        args: phase2Args,
        cwd: providerCwd,
        files,
        runner: options.runner,
        providerStderrMode: options.providerStderrMode,
        env: childEnv ?? providerEnv ?? options.env,
        ...(childEnv === undefined ? {} : { childEnv }),
        signal: options.signal,
        timeoutMs: attemptBudgetMs,
        attempt,
        sessionId,
        targetOrdinal: context.targetOrdinal,
        ...(dispatchProvenance === undefined ? {} : { dispatchProvenance }),
        ...(parentScope === undefined ? {} : { spawnFailureScope: parentScope }),
        model: context.model,
        captureStdout,
        spawnRetry,
        startSpawnTry: nextFormatSpawnTry,
        ...(options.progress === undefined ? {} : { progress: options.progress }),
        emit: options.emit,
        runId: options.runId,
        workflowId: options.workflowId,
      });
      lastFormatSpawnEventId = formatSpawnEventId;
      nextFormatSpawnTry = formatSpawnTry + 1;

      // A rate limit in the format phase is not a schema violation: the provider
      // never answered the reformat request. Retry the same session after a
      // bounded backoff without consuming a validation attempt or rewriting the
      // repair prompt as though the model had produced a bad shape.
      // Only the captured streams are authoritative here: the output file may
      // still hold the previous attempt's bytes, which would turn a stale limit
      // into a false retry.
      const rateLimitDetail =
        detectProviderRateLimit(phase2Result.stdout) ??
        detectProviderRateLimit(phase2Result.stderr, { rawErrorChannel: true });
      if (rateLimitDetail !== undefined) {
        rateLimitTries += 1;
        const canRetryRateLimit =
          rateLimitTries < spawnRetry.maxAttempts && options.signal?.aborted !== true;
        const delayMs = canRetryRateLimit
          ? spawnRetryDelayMs(spawnRetry, rateLimitTries)
          : undefined;
        const rateLimitFailure = providerRateLimitFailure({
          stepId: step.id,
          target: target.provider,
          phase: "format",
          attempts: rateLimitTries,
          detail: rateLimitDetail,
          provider: working.command ?? target.provider,
          sessionId,
          attempt,
          ...(context.model === undefined ? {} : { model: context.model }),
        });
        const message = rateLimitFailure.failure.message;
        await appendAttemptLog(files.attemptsFile, {
          timestamp: new Date().toISOString(),
          provider: target.provider,
          ...(context.model === undefined ? {} : { model: context.model }),
          phase: "format",
          attempt,
          spawnTry: formatSpawnTry,
          failureCode: "agent_provider_failed",
          message,
          rateLimited: true,
          transient: true,
          decision: canRetryRateLimit ? "retryFormat" : "fail",
          ...(delayMs === undefined ? {} : { delayMs }),
        });
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: options.workflowId,
            stepId: step.id,
            type: "agent.attemptFailed",
            payload: {
              phase: "format",
              attempt,
              spawnTry: formatSpawnTry,
              provider: target.provider,
              model: context.model,
              sessionId,
              rateLimited: true,
              transient: true,
              decision: canRetryRateLimit ? "retryFormat" : "fail",
              ...(delayMs === undefined ? {} : { delayMs }),
              message,
              ...dispatchProvenanceFields(dispatchProvenance, {
                targetOrdinal: context.targetOrdinal,
                formatValidationAttempt: attempt,
                formatSpawnTry,
                spawnEventId: formatSpawnEventId,
              }),
            },
          }),
        );
        if (isSignalAborted(options.signal)) {
          throw workingAgentAbortError(
            `Working agent step ${step.id} target '${target.provider}' format phase was aborted.`,
          );
        }
        if (!canRetryRateLimit) {
          parentScope?.record(rateLimitFailure, formatSpawnEventId);
          throw rateLimitFailure;
        }
        await sleep(delayMs ?? 0, options.signal);
        if (isSignalAborted(options.signal)) {
          throw workingAgentAbortError(
            `Working agent step ${step.id} target '${target.provider}' format phase was aborted.`,
          );
        }
        continue;
      }

      try {
        await writeCapturedStdoutOutput({
          provider: target.provider,
          stepId: step.id,
          outputFile: files.outputFile,
          captureMode: step.output.captureMode,
          stdout: phase2Result.stdout,
          output: working.output,
          extractOutputHook: context.extractOutputHook,
        });
        const formatted = await readWorkingAgentOutput({
          stepId: step.id,
          outputFile: files.outputFile,
          step,
        });
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: options.workflowId,
            stepId: step.id,
            type: "agent.outputReceived",
            payload: {
              phase: "format",
              attempt,
              sessionId,
              outputFile: files.outputFile,
              outputSize: await outputFileSize(files.outputFile),
              valid: true,
              // Propagate the successful format spawn reference explicitly:
              // `sessionId` is reused across attempts and cannot identify the
              // actual spawn that produced this output.
              ...dispatchProvenanceFields(dispatchProvenance, {
                targetOrdinal: context.targetOrdinal,
                formatValidationAttempt: attempt,
                spawnEventId: formatSpawnEventId,
              }),
            },
          }),
        );
        return formatted;
      } catch (error) {
        // Rate-limit failures raised while writing/reading the output are
        // transient provider limits, never validation failures: forward them
        // unchanged so the dispatch loop backs off instead of re-prompting.
        if (error instanceof TrailStepFailureError && isProviderRateLimitFailure(error.failure)) {
          parentScope?.record(error, formatSpawnEventId);
          throw error;
        }
        // Output validation/parse failure: retry Phase 2 in the SAME session.
        // The worker (Phase 1) is never re-run for format failures.
        formatFailureMessage = errorMessage(error);
        validationDiagnostics.push(`format attempt ${attempt}: ${formatFailureMessage}`);
      }
      // A new validation attempt starts a fresh process-level spawn counter; only
      // rate-limit retries (which repeat the same attempt) continue it.
      attempt += 1;
      nextFormatSpawnTry = 1;
    }

    const exhaustedFailure = new TrailStepFailureError({
      code: "agent_target_failed",
      message: `Working agent step ${step.id} target '${target.provider}' failed output validation after ${MAX_FORMAT_ATTEMPTS} format attempts in session ${sessionId}.`,
      details: {
        phase: "format",
        provider: target.provider,
        sessionId,
        attempts: MAX_FORMAT_ATTEMPTS,
        validationDiagnostics,
        phase1Tail,
      },
    });
    // Preserve the last format spawn reference via the side channel, not in
    // failure.details (and not only in the overwritten per-attempt usage
    // artifact), so the outer `agent.attemptFailed` provenance can reference
    // the actual last format spawn while the raw failure stays unchanged.
    // The new aggregate is bound directly to the final output-producing
    // format dispatch; the swallowed validator error is never forwarded as
    // though it were the aggregate, and pre-dispatch prep/budget failures
    // never reuse work or earlier-format IDs. Without a real format spawn,
    // no reference is fabricated.
    if (lastFormatSpawnEventId !== undefined) {
      parentScope?.record(exhaustedFailure, lastFormatSpawnEventId);
    }
    throw exhaustedFailure;
  } catch (error) {
    throw markPostPhase1Failure(error, options.signal, target, sessionId);
  }
}
