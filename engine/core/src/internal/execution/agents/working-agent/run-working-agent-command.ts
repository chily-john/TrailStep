import { mkdir } from "node:fs/promises";
import type {
  TrailStepAgentTarget,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Event } from "../../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type {
  AgentProgressTracker,
  ProviderWorkingRunner,
  WorkingAgentProcessRunner,
} from "../../../../contracts/process/process.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../authoring/step/step.js";
import {
  resolveAgentTargets,
  resolveSpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
} from "../../../providers/targeting/targeting.js";
import { writePromptRecord } from "../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../run-store/events/events.js";
import {
  throwIfSignalAborted,
  workflowCancellationErrorFrom,
} from "../../cancellation/cancellation.js";
import {
  createSpawnFailureScope,
  dispatchProvenanceFields,
} from "../../dispatch-provenance/dispatch-provenance.js";
import { TRANSIENT_FAILURE_CODES } from "../../failures/failures.js";
import {
  resolveStepAgentFiles,
  type WorkingAgentFiles,
} from "../step-agent-files/step-agent-files.js";
import { appendAttemptLog } from "./attempts/attempts.js";
import {
  exitCodeFromDetails,
  isTransientWorkingAgentFailure,
  stderrTailFromDetails,
  workingAgentAbortError,
} from "./failures/failures.js";
import { buildWorkingAgentPrompt } from "./prompts/prompts.js";
import {
  runWorkingAgentTargetAttempt,
  summarizeWorkingAgentAttemptFailure,
  type WorkingAgentAttemptFailure,
} from "./targets/targets.js";

export async function runWorkingAgentCommand<TOutput extends PlainObject>(options: {
  readonly config: TrailStepConfig;
  readonly workflowId: string;
  readonly roleName: string;
  readonly role: WorkflowAgentRole;
  readonly step: AgentStepRequestConfig<PlainObject, TOutput>;
  readonly renderedPrompt: string;
  readonly runDir: string;
  readonly cwd: string;
  readonly tmpDir?: string;
  readonly runner?: WorkingAgentProcessRunner;
  readonly providerWorkingRunner?: ProviderWorkingRunner;
  /** Whether working-agent child stderr mirrors to host stderr or is capture-only. */
  readonly providerStderrMode?: "mirror" | "capture";
  /** Environment consulted for Windows PATH resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Called with the selected target immediately before each target attempt runs. */
  readonly onTargetAttempt?: (target: TrailStepAgentTarget) => void | Promise<void>;
  readonly stepIndex: number;
  /**
   * Explicit A2b dispatch context for provenance on working-agent events.
   * Absent in legacy direct calls, which keep the legacy event shape.
   */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  readonly files?: WorkingAgentFiles;
  readonly signal?: AbortSignal;
  /** Optional live liveness probe shared with the attempt heartbeat. */
  readonly progress?: AgentProgressTracker;
  readonly emit: (event: Event) => Promise<void>;
  readonly runId: string;
}): Promise<TOutput> {
  throwIfSignalAborted(options.signal);
  const targets = resolveAgentTargets({
    config: options.config,
    workflowId: options.workflowId,
    roleName: options.roleName,
    roleSize: options.role.size,
  });

  const files =
    options.files ??
    resolveStepAgentFiles({
      runDir: options.runDir,
      stepId: options.step.id,
      stepIndex: options.stepIndex,
    });
  await mkdir(files.stepDir, { recursive: true });
  await writePromptRecord({
    promptFile: files.promptFile,
    content: buildWorkingAgentPrompt({
      prompt: options.renderedPrompt,
      outputFile: files.outputFile,
      outputSchema: options.step.output.jsonSchema,
      captureMode: options.step.output.captureMode,
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
    }),
  });

  const failures: WorkingAgentAttemptFailure[] = [];
  let lastAttemptTransient = false;
  const timeoutMs = options.step.timeout;
  const configuredSpawnRetry = resolveSpawnRetryPolicy({
    workflow: options.config.workflows?.[options.workflowId]?.settings?.spawnRetry,
    global: options.config.settings?.spawnRetry,
  });
  // The inner per-target spawn retry loop runs only on the step's first
  // attempt. A step-level retry round re-runs the target chain with one
  // dispatch per target, so the two retry layers cannot multiply: with
  // defaults (spawnRetry.maxAttempts 4, retry.maxAttempts 2) one transient
  // target is dispatched at most 4 + (2 - 1) = 5 times.
  const stepAttempt = options.dispatchProvenance?.stepAttempt ?? 1;
  const spawnRetry =
    stepAttempt > 1 ? { ...configuredSpawnRetry, maxAttempts: 1 } : configuredSpawnRetry;

  for (const [targetIndex, target] of targets.entries()) {
    const targetOrdinal = targetIndex + 1;
    throwIfSignalAborted(options.signal);
    await options.onTargetAttempt?.(target);
    // Emit agent.targetSelected event
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: options.step.id,
        type: "agent.targetSelected",
        payload: {
          provider: target.provider,
          model: target.model,
          thinking: target.thinking,
          ...dispatchProvenanceFields(options.dispatchProvenance, { targetOrdinal }),
        },
      }),
    );
    // Transient spawn failures (process-level deaths such as Windows
    // STATUS_DLL_INIT_FAILED) retry the SAME target with exponential backoff
    // before the target is consumed, so a spawn-storm burst cannot burn the
    // whole fallback chain in under a second.
    let formatPhaseTerminal = false;
    for (let spawnTry = 1; ; spawnTry += 1) {
      throwIfSignalAborted(options.signal);
      // Fresh ephemeral failure-correlation root for this dispatch attempt.
      // A reused error value must never carry an earlier attempt’s spawn
      // reference, and sibling/concurrent attempts never share a root.
      const failureScope = createSpawnFailureScope();
      try {
        return await runWorkingAgentTargetAttempt({
          ...options,
          target,
          targetOrdinal,
          workSpawnTry: spawnTry,
          files,
          timeoutMs,
          spawnRetry,
          spawnFailureScope: failureScope,
        });
      } catch (error) {
        const cancellation = workflowCancellationErrorFrom(error, options.signal);
        if (cancellation !== undefined) {
          throw cancellation;
        }
        const transient = isTransientWorkingAgentFailure(error);
        const aborted = isSignalAborted(options.signal);
        // Cancellation is not a target failure: an AbortError cancellation skips
        // the outer attemptFailed record/event (the layer that observed the
        // abort already recorded any bounded retry failure) and surfaces quiet
        // cancellation. Structured timeout failures still emit their trail
        // event before the abort check below.
        if (aborted && error instanceof Error && error.name === "AbortError") {
          throw workingAgentAbortError(
            `Working agent step ${options.step.id} for role ${options.roleName} was aborted.`,
          );
        }
        const canRetry = transient && spawnTry < spawnRetry.maxAttempts && !aborted;
        const failureSummary = summarizeWorkingAgentAttemptFailure(target, error);
        const details = error instanceof TrailStepFailureError ? error.failure.details : undefined;
        const phase = detailString(details, "phase") ?? "work";
        const exitCode = exitCodeFromDetails(details);
        const stderrTail = stderrTailFromDetails(details);
        const rateLimited = isRateLimitedDetails(details);
        const delayMs = canRetry ? spawnRetryDelayMs(spawnRetry, spawnTry) : undefined;
        const formatTerminal = !canRetry && phase === "format";
        // A terminal format failure stops the whole target chain, so its
        // decision must not claim another target will be dispatched.
        const decision = canRetry ? "retry" : formatTerminal ? "fail" : "nextTarget";
        // Correlation is read by error identity from this attempt’s scope,
        // not from failure.details: the raw failure (code/retryability/
        // details, including non-record details) reaches the step.failed
        // projection unchanged, while this event’s provenance references
        // the spawn. The read happens before the scope is closed.
        const spawnEventId = failureScope.read(error);

        await appendAttemptLog(files.attemptsFile, {
          timestamp: new Date().toISOString(),
          provider: target.provider,
          ...(target.model === undefined ? {} : { model: target.model }),
          phase,
          ...(typeof detailNumber(details, "attempt") === "number"
            ? { attempt: detailNumber(details, "attempt") }
            : {}),
          spawnTry,
          ...(exitCode >= 0 ? { exitCode } : {}),
          failureCode: failureSummary.code,
          message: failureSummary.message,
          transient,
          ...(rateLimited ? { rateLimited: true } : {}),
          decision,
          ...(delayMs === undefined ? {} : { delayMs }),
          ...(stderrTail === undefined ? {} : { stderrTail }),
        });
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: options.workflowId,
            stepId: options.step.id,
            type: "agent.attemptFailed",
            payload: {
              provider: target.provider,
              model: target.model,
              phase,
              spawnTry,
              ...(exitCode >= 0 ? { exitCode } : {}),
              failureCode: failureSummary.code,
              transient,
              ...(rateLimited ? { rateLimited: true } : {}),
              decision,
              ...(delayMs === undefined ? {} : { delayMs }),
              ...(stderrTail === undefined ? {} : { stderrTail }),
              message: failureSummary.message,
              // Link this failure to the actual spawn attempt when the
              // provider recorded one. Pre-spawn failures keep available
              // context (target ordinal + work spawn retry) with no spawn
              // reference rather than a fabricated one.
              ...dispatchProvenanceFields(options.dispatchProvenance, {
                targetOrdinal,
                workSpawnTry: spawnTry,
                ...(spawnEventId === undefined ? {} : { spawnEventId }),
              }),
            },
          }),
        );

        if (aborted) {
          throw workingAgentAbortError(
            `Working agent step ${options.step.id} for role ${options.roleName} was aborted.`,
          );
        }
        if (!canRetry) {
          failures.push(failureSummary);
          lastAttemptTransient = transient;
          // A format-phase failure is terminal for the entire target chain:
          // Phase 1 work already completed in its pinned session, so falling
          // back to another target would re-run non-idempotent work.
          formatPhaseTerminal = formatTerminal;
          break;
        }
        await sleep(delayMs ?? 0, options.signal);
        const afterSleepCancellation = workflowCancellationErrorFrom(undefined, options.signal);
        if (afterSleepCancellation !== undefined) {
          throw afterSleepCancellation;
        }
        if (isSignalAborted(options.signal)) {
          throw workingAgentAbortError(
            `Working agent step ${options.step.id} for role ${options.roleName} was aborted.`,
          );
        }
      } finally {
        failureScope.close();
      }
    }
    if (formatPhaseTerminal || isSignalAborted(options.signal)) {
      break;
    }
  }

  // An abort that landed while the final failure event was being written must
  // still surface as cancellation rather than an exhausted target chain.
  const finalCancellation = workflowCancellationErrorFrom(undefined, options.signal);
  if (finalCancellation !== undefined) {
    throw finalCancellation;
  }
  if (isSignalAborted(options.signal)) {
    throw workingAgentAbortError(
      `Working agent step ${options.step.id} for role ${options.roleName} was aborted.`,
    );
  }

  const lastFailure = failures[failures.length - 1];
  // Preserve the transient classification of the final provider failure so
  // automatic step retry can see it: the aggregate exhausted code stays
  // permanent for deterministic failures, but carries retryable: true when
  // the last target failed transiently. Format-phase failures are never
  // retryable at the step layer: Phase 1 work is already complete in its
  // pinned session, so a format failure must not re-run the work phase.
  const retryable =
    lastFailure !== undefined &&
    !isFormatPhaseFailure(lastFailure) &&
    isTransientStepProviderFailure(lastFailure.code, lastAttemptTransient);
  throw new TrailStepFailureError({
    code: "agent_target_exhausted",
    message:
      `Working agent step ${options.step.id} for role ${options.roleName} exhausted ${failures.length} target(s)` +
      (lastFailure === undefined
        ? "."
        : `; last failure: ${lastFailure.code} — ${lastFailure.message}`),
    ...(retryable ? { retryable: true } : {}),
    details: {
      stepId: options.step.id,
      roleName: options.roleName,
      attempts: failures,
    },
  });
}

/**
 * Whether the final provider failure is classifiable as transient for the
 * automatic step retry loop. `agent_provider_failed` is ambiguous (an exit
 * code 1 is deterministic while a rate limit or NTSTATUS death is transient),
 * so it uses the per-attempt transient classification; the remaining codes
 * use the canonical transient-code allowlist.
 */
function isFormatPhaseFailure(failure: WorkingAgentAttemptFailure): boolean {
  return (
    typeof failure.details === "object" &&
    failure.details !== null &&
    (failure.details as { readonly phase?: unknown }).phase === "format"
  );
}

function isTransientStepProviderFailure(code: string, transient: boolean): boolean {
  // Provider failures and spawn errors are ambiguous by code alone: an exit
  // code 1 or an ENOENT spawn is deterministic while a rate limit, NTSTATUS
  // death, or EAGAIN spawn is transient. Use the per-attempt classification
  // so a deterministic failure never buys an automatic step retry.
  if (code === "agent_provider_failed" || code === "agent_provider_spawn_error") {
    return transient;
  }
  return TRANSIENT_FAILURE_CODES.includes(code);
}

/** Whether the provider answered with a temporary rate limit (HTTP 429). */
function isRateLimitedDetails(details: unknown): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { readonly rateLimited?: unknown }).rateLimited === true
  );
}

function detailString(details: unknown, field: string): string | undefined {
  const value =
    typeof details === "object" && details !== null
      ? (details as Record<string, unknown>)[field]
      : undefined;
  return typeof value === "string" ? value : undefined;
}

function detailNumber(details: unknown, field: string): number | undefined {
  const value =
    typeof details === "object" && details !== null
      ? (details as Record<string, unknown>)[field]
      : undefined;
  return typeof value === "number" ? value : undefined;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
