import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  TrailStepAgentTarget,
  TrailStepProviderManifest,
} from "../../../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Event } from "../../../../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import type {
  AgentProgressTracker,
  WorkingAgentProcessResult,
  WorkingAgentProcessRunner,
} from "../../../../../../contracts/process/process.types.js";
import { errorMessage } from "../../../../../../json/json.js";
import { resolveCliCommandForSpawn } from "../../../../../providers/cli-runtime/process/process.js";
import {
  type SpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
} from "../../../../../providers/targeting/targeting.js";
import { createEvent } from "../../../../../run-store/events/events.js";
import { throwIfSignalAborted } from "../../../../cancellation/cancellation.js";
import {
  createSpawnFailureScope,
  dispatchProvenanceFields,
  type SpawnFailureScope,
} from "../../../../dispatch-provenance/dispatch-provenance.js";
import {
  spawnWorkingAgentProcess,
  withBoundedSettlement,
} from "../../../agent-process/agent-process.js";
import type { WorkingAgentFiles } from "../../../step-agent-files/step-agent-files.js";
import { appendAttemptLog, appendStderrArtifact } from "../../attempts/attempts.js";
import {
  isTransientFormatPhaseFailure,
  isTransientSpawnExitCode,
  spawnErrorCodeFromError,
  workingAgentAbortError,
} from "../../failures/failures.js";

const STDERR_TAIL_LIMIT = 2000;

/**
 * Spawns the format (Phase 2) resume, retrying transient process-level spawn
 * failures in the SAME session with exponential backoff before giving up.
 * Phase 1 work is never re-run here; the retry absorbs transient OS-level
 * deaths (e.g. Windows `STATUS_DLL_INIT_FAILED`) instead of throwing away a
 * completed work phase. Non-transient exit codes fail immediately.
 */
export async function spawnFormatWithTransientRetry(options: {
  readonly stepId: string;
  readonly target: TrailStepAgentTarget;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly files: WorkingAgentFiles;
  readonly runner?: WorkingAgentProcessRunner;
  readonly providerStderrMode?: "mirror" | "capture";
  /** Environment consulted for Windows PATH resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Child environment override, already merged with inherited values. */
  readonly childEnv?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly attempt: number;
  readonly sessionId: string;
  /** 1-based position of this target in the fallback chain (A2b). */
  readonly targetOrdinal: number;
  /** Explicit A2b dispatch context for provenance on format events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Borrowed ephemeral failure-correlation parent (owned by the command). */
  readonly spawnFailureScope?: SpawnFailureScope;
  readonly model?: string;
  readonly captureStdout: boolean;
  readonly spawnRetry: SpawnRetryPolicy;
  /**
   * 1-based first process-level spawn try. The two-phase loop continues the
   * counter across format attempts (including rate-limit retries) so every
   * `agent.spawned` in one step attempt keeps a distinct `formatSpawnTry`.
   */
  readonly startSpawnTry?: number;
  readonly progress?: AgentProgressTracker;
  readonly emit: (event: Event) => Promise<void>;
  readonly runId: string;
  readonly workflowId: string;
}): Promise<{
  readonly result: WorkingAgentProcessResult;
  readonly spawnEventId: string;
  readonly spawnTry: number;
}> {
  const { spawnRetry } = options;
  const dispatchProvenance = options.dispatchProvenance;
  const parentScope = options.spawnFailureScope;
  for (let spawnTry = options.startSpawnTry ?? 1; ; spawnTry += 1) {
    throwIfSignalAborted(options.signal);
    // Fresh per-transient-spawn child. Handled transient failures and successes
    // discard it; only terminal spawn failures forward to the parent before close.
    const spawnScope = createSpawnFailureScope();
    let spawnEventId: string;
    try {
      const spawnedEvent = createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: options.stepId,
        type: "agent.spawned",
        payload: {
          provider: options.target.provider,
          model: options.model,
          phase: "format",
          attempt: options.attempt,
          spawnTry,
          sessionId: options.sessionId,
          promptFile: options.files.repairPromptFile,
          outputFile: options.files.outputFile,
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal: options.targetOrdinal,
            formatValidationAttempt: options.attempt,
            formatSpawnTry: spawnTry,
          }),
        },
      });
      await options.emit(spawnedEvent);
      spawnEventId = spawnedEvent.id;
      await options.emit(
        createEvent({
          runId: options.runId,
          workflowId: options.workflowId,
          stepId: options.stepId,
          type: "agent.promptSent",
          payload: {
            phase: "format",
            attempt: options.attempt,
            spawnTry,
            promptFile: options.files.repairPromptFile,
            sessionId: options.sessionId,
            ...dispatchProvenanceFields(dispatchProvenance, {
              targetOrdinal: options.targetOrdinal,
              formatValidationAttempt: options.attempt,
              formatSpawnTry: spawnTry,
              spawnEventId,
            }),
          },
        }),
      );

      let result: WorkingAgentProcessResult;
      try {
        throwIfSignalAborted(options.signal);
        result = await spawnManifestPhase({
          phase: "format",
          stepId: options.stepId,
          provider: options.target.provider,
          command: options.command,
          args: options.args,
          cwd: options.cwd,
          model: options.model,
          promptFile: options.files.repairPromptFile,
          outputFile: options.files.outputFile,
          stdio: options.captureStdout ? "pipe" : "inherit",
          runner: options.runner,
          providerStderrMode: options.providerStderrMode,
          env: options.env,
          ...(options.childEnv === undefined ? {} : { childEnv: options.childEnv }),
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          ...(options.progress === undefined ? {} : { progress: options.progress }),
        });
      } catch (error) {
        // A thrown transient spawn failure retries Phase 2 in the SAME
        // session instead of escaping to the outer target loop and re-running
        // the completed work phase. Non-transient errors (timeout, ENOENT,
        // cancellation) fail immediately.
        if (!isTransientFormatPhaseFailure(error)) {
          spawnScope.record(error, spawnEventId);
          parentScope?.forward(error, spawnScope);
          throw error;
        }
        const transientFailure = error instanceof TrailStepFailureError ? error.failure : undefined;
        const failureCode = transientFailure?.code ?? "agent_provider_spawn_error";
        const message = transientFailure?.message ?? errorMessage(error);
        const aborted = isSignalAborted(options.signal);
        const canRetry = spawnTry < spawnRetry.maxAttempts && !aborted;
        const delayMs = canRetry ? spawnRetryDelayMs(spawnRetry, spawnTry) : undefined;
        await recordFormatAttemptFailure({
          options,
          spawnTry,
          spawnEventId,
          failureCode,
          message,
          transient: true,
          canRetry,
          ...(delayMs === undefined ? {} : { delayMs }),
        });
        if (aborted) {
          throw formatPhaseAbortError(options);
        }
        if (!canRetry) {
          spawnScope.record(error, spawnEventId);
          parentScope?.forward(error, spawnScope);
          throw error;
        }
        await sleep(delayMs ?? 0, options.signal);
        if (isSignalAborted(options.signal)) {
          throw formatPhaseAbortError(options);
        }
        continue;
      }
      if (result.exitCode === 0) {
        return { result, spawnEventId, spawnTry };
      }

      const transient = isTransientSpawnExitCode(result.exitCode);
      const stderrTail = tailString(result.stderr);
      await appendStderrArtifact(
        options.files.stderrFile,
        { phase: "format", spawnTry, exitCode: result.exitCode },
        result.stderr,
      );
      const canRetry =
        transient && spawnTry < spawnRetry.maxAttempts && options.signal?.aborted !== true;
      const delayMs = canRetry ? spawnRetryDelayMs(spawnRetry, spawnTry) : undefined;
      const message = `Working agent step ${options.stepId} target '${options.target.provider}' exited with code ${result.exitCode}.`;

      await appendAttemptLog(options.files.attemptsFile, {
        timestamp: new Date().toISOString(),
        provider: options.target.provider,
        ...(options.model === undefined ? {} : { model: options.model }),
        phase: "format",
        attempt: options.attempt,
        spawnTry,
        exitCode: result.exitCode,
        failureCode: "agent_provider_failed",
        message,
        transient,
        decision: canRetry ? "retryFormat" : "fail",
        ...(delayMs === undefined ? {} : { delayMs }),
        ...(stderrTail === undefined ? {} : { stderrTail }),
      });
      await options.emit(
        createEvent({
          runId: options.runId,
          workflowId: options.workflowId,
          stepId: options.stepId,
          type: "agent.attemptFailed",
          payload: {
            phase: "format",
            attempt: options.attempt,
            spawnTry,
            provider: options.target.provider,
            model: options.model,
            sessionId: options.sessionId,
            exitCode: result.exitCode,
            transient,
            decision: canRetry ? "retryFormat" : "fail",
            ...(delayMs === undefined ? {} : { delayMs }),
            ...(stderrTail === undefined ? {} : { stderrTail }),
            message,
            ...dispatchProvenanceFields(dispatchProvenance, {
              targetOrdinal: options.targetOrdinal,
              formatValidationAttempt: options.attempt,
              formatSpawnTry: spawnTry,
              spawnEventId,
            }),
          },
        }),
      );

      if (isSignalAborted(options.signal)) {
        throw formatPhaseAbortError(options);
      }
      if (!canRetry) {
        const formatFailure = new TrailStepFailureError({
          code: "agent_provider_failed",
          message,
          details: {
            phase: "format",
            attempt: options.attempt,
            sessionId: options.sessionId,
            exitCode: result.exitCode,
            provider: options.command,
            target: options.target.provider,
            ...(options.model === undefined ? {} : { model: options.model }),
            transient,
            spawnTry,
            ...(stderrTail === undefined ? {} : { stderrTail }),
          },
        });
        spawnScope.record(formatFailure, spawnEventId);
        parentScope?.forward(formatFailure, spawnScope);
        throw formatFailure;
      }
      await sleep(delayMs ?? 0, options.signal);
      if (isSignalAborted(options.signal)) {
        throw formatPhaseAbortError(options);
      }
    } finally {
      spawnScope.close();
    }
  }
}

function formatPhaseAbortError(
  options: Parameters<typeof spawnFormatWithTransientRetry>[0],
): Error {
  return workingAgentAbortError(
    `Working agent step ${options.stepId} target '${options.target.provider}' format phase was aborted.`,
  );
}

async function recordFormatAttemptFailure(params: {
  readonly options: Parameters<typeof spawnFormatWithTransientRetry>[0];
  readonly spawnTry: number;
  readonly spawnEventId: string;
  readonly failureCode: string;
  readonly message: string;
  readonly transient: boolean;
  readonly canRetry: boolean;
  readonly delayMs?: number;
}): Promise<void> {
  const { options, spawnTry, spawnEventId, failureCode, message, transient, canRetry, delayMs } =
    params;
  const decision = canRetry ? "retryFormat" : "fail";
  await appendAttemptLog(options.files.attemptsFile, {
    timestamp: new Date().toISOString(),
    provider: options.target.provider,
    ...(options.model === undefined ? {} : { model: options.model }),
    phase: "format",
    attempt: options.attempt,
    spawnTry,
    failureCode,
    message,
    transient,
    decision,
    ...(delayMs === undefined ? {} : { delayMs }),
  });
  await options.emit(
    createEvent({
      runId: options.runId,
      workflowId: options.workflowId,
      stepId: options.stepId,
      type: "agent.attemptFailed",
      payload: {
        phase: "format",
        attempt: options.attempt,
        spawnTry,
        provider: options.target.provider,
        model: options.model,
        sessionId: options.sessionId,
        failureCode,
        transient,
        decision,
        ...(delayMs === undefined ? {} : { delayMs }),
        message,
        ...dispatchProvenanceFields(options.dispatchProvenance, {
          targetOrdinal: options.targetOrdinal,
          formatValidationAttempt: options.attempt,
          formatSpawnTry: spawnTry,
          spawnEventId,
        }),
      },
    }),
  );
}

export function resolveManifestWorkingCwd(
  executionCwd: string,
  manifest: TrailStepProviderManifest,
): string {
  return manifest.cwd === undefined ? executionCwd : resolve(executionCwd, manifest.cwd);
}

export function resolveManifestWorkingEnv(
  inherited: Readonly<Record<string, string | undefined>> | undefined,
  manifest: TrailStepProviderManifest,
): Readonly<Record<string, string>> | undefined {
  const values = manifest.env?.values;
  if (values === undefined) {
    return undefined;
  }
  const defined = Object.fromEntries(
    Object.entries(inherited ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  return { ...defined, ...values };
}

export function tailString(
  value: string | undefined,
  limit = STDERR_TAIL_LIMIT,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value.length > limit ? value.slice(-limit) : value;
}

export async function spawnManifestPhase(options: {
  readonly phase: "work" | "format";
  readonly stepId: string;
  readonly provider: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly model?: string;
  readonly promptFile: string;
  readonly outputFile: string;
  readonly stdio: "pipe" | "inherit";
  readonly runner?: WorkingAgentProcessRunner;
  readonly providerStderrMode?: "mirror" | "capture";
  /** Environment consulted for Windows PATH resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Child environment override, already merged with inherited values. */
  readonly childEnv?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly progress?: AgentProgressTracker;
}): Promise<WorkingAgentProcessResult> {
  throwIfSignalAborted(options.signal);
  // npm-installed provider CLIs (e.g. pi) are .cmd shims on Windows and cannot
  // be spawned by bare name with shell:false; resolve to the Node entrypoint
  // (no-op on other platforms) so argv is never reinterpreted by a shell.
  const executable = await resolveCliCommandForSpawn({
    command: options.command,
    args: options.args,
    env: options.env,
  });
  throwIfSignalAborted(options.signal);
  // Link caller cancellation and the per-phase timeout into one signal so a
  // timed-out phase actually terminates the child process tree (the spawn
  // primitive kills on abort) instead of leaking it. The race rejection below
  // still covers runners that ignore the signal entirely. The timer is always
  // cleared on settle so idle timeouts cannot fire into later phases.
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = (): void => controller.abort(options.signal?.reason);
  if (isSignalAborted(options.signal)) {
    controller.abort(options.signal?.reason);
  } else {
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let spawnPromiseSettled: Promise<void> | undefined;
  try {
    throwIfSignalAborted(options.signal);
    const spawnPromise = (options.runner ?? spawnWorkingAgentProcess)({
      command: executable.command,
      args: executable.args,
      cwd: options.cwd,
      shell: false,
      stdio: options.stdio,
      promptFile: options.promptFile,
      outputFile: options.outputFile,
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.childEnv === undefined ? {} : { env: options.childEnv }),
      stderrMode: options.providerStderrMode,
      signal: controller.signal,
      ...(options.progress === undefined ? {} : { progress: options.progress }),
    });
    // Observes the spawn promise without changing what the caller awaits, so the timeout
    // branch below can wait for the child to actually die before it throws.
    spawnPromiseSettled = Promise.resolve(spawnPromise).then(
      () => undefined,
      () => undefined,
    );
    if (options.timeoutMs === undefined) {
      return await spawnPromise;
    }
    return await Promise.race([
      spawnPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error("working_agent_timeout"));
        }, options.timeoutMs);
      }),
    ]);
  } catch (error) {
    if (timedOut || (error instanceof Error && error.message === "working_agent_timeout")) {
      // The race rejected on our timer, not on the child's exit. Give termination a bounded
      // moment to complete so the retry starts with a dead predecessor.
      if (spawnPromiseSettled !== undefined) {
        await withBoundedSettlement(spawnPromiseSettled, options.timeoutMs);
      }
      throw new TrailStepFailureError({
        code: "agent_provider_timeout",
        message: `Working agent step ${options.stepId} target '${options.provider}' timed out after ${options.timeoutMs}ms in ${options.phase} phase.`,
        details: {
          phase: options.phase,
          target: options.provider,
          ...(options.model === undefined ? {} : { model: options.model }),
          timeoutMs: options.timeoutMs,
        },
      });
    }
    if (controller.signal.aborted) {
      // Caller (workflow timeout/cancellation) aborted the phase: preserve
      // cancellation semantics instead of masking it as a spawn error.
      throw error;
    }
    throw new TrailStepFailureError({
      code: "agent_provider_spawn_error",
      message: `Working agent step ${options.stepId} could not start target '${options.provider}'.`,
      details: {
        phase: options.phase,
        target: options.provider,
        ...(options.model === undefined ? {} : { model: options.model }),
        cause: errorMessage(error),
        ...(spawnErrorCodeFromError(error) === undefined
          ? {}
          : { spawnErrorCode: spawnErrorCodeFromError(error) }),
      },
    });
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

/** Best-effort byte size for observability; never masks the main result. */
export async function outputFileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

const PHASE_1_TAIL_LIMIT = 2000;

export async function readPhase1Tail(
  workFile: string,
  limit = PHASE_1_TAIL_LIMIT,
): Promise<string> {
  try {
    const workText = await readFile(workFile, "utf8");
    return workText.length > limit ? workText.slice(-limit) : workText;
  } catch {
    return "";
  }
}

export async function writePhaseUsageFile(options: {
  readonly usageFile: string;
  readonly sessionId: string;
  readonly provider: string;
  readonly model?: string;
}): Promise<void> {
  try {
    await writeFile(
      options.usageFile,
      `${JSON.stringify(
        {
          sessionId: options.sessionId,
          provider: options.provider,
          ...(options.model === undefined ? {} : { model: options.model }),
          phases: 2,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  } catch {
    // Best-effort only; never mask the main result.
  }
}

/**
 * Reclassifies any marker-less error thrown after Phase 1 work completed as a
 * format-phase failure, so the outer command treats it as terminal for the
 * target chain instead of falling back and re-running non-idempotent work.
 * Cancellation keeps its AbortError shape/identity; an existing structured
 * `phase: "format"` failure is returned unchanged to preserve identity.
 */
export function markPostPhase1Failure(
  error: unknown,
  signal: AbortSignal | undefined,
  target: TrailStepAgentTarget,
  sessionId: string,
): unknown {
  if (isSignalAborted(signal) || (error instanceof Error && error.name === "AbortError")) {
    return error;
  }
  if (error instanceof TrailStepFailureError) {
    const details = error.failure.details;
    if (isRecord(details) && details.phase === "format") {
      return error;
    }
    return new TrailStepFailureError({
      ...error.failure,
      details: {
        ...(isRecord(details) ? details : {}),
        ...(details === undefined || isRecord(details) ? {} : { cause: details }),
        phase: "format",
      },
    });
  }
  return new TrailStepFailureError({
    code: "agent_target_failed",
    message: errorMessage(error),
    details: { phase: "format", target: target.provider, sessionId },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
