import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  TrailStepAgentTarget,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Event } from "../../../../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import type {
  AgentProgressTracker,
  WorkingAgentProcessResult,
  WorkingAgentProcessRunner,
} from "../../../../../../contracts/process/process.types.js";
import { withTrailstepTmpDirEnv } from "../../../../../../contracts/trailstep/trailstep.js";
import type { PlainObject } from "../../../../../../json/json.js";
import { errorMessage } from "../../../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../../../authoring/step/step.js";
import { resolveCliCommandForSpawn } from "../../../../../providers/cli-runtime/process/process.js";
import { createEvent } from "../../../../../run-store/events/events.js";
import {
  throwIfSignalAborted,
  workflowCancellationFromSignal,
} from "../../../../cancellation/cancellation.js";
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
import { readWorkingAgentOutput } from "../../../step-agent-output/step-agent-output.js";
import { spawnErrorCodeFromError } from "../../failures/failures.js";
import { buildWorkingAgentArgs } from "./build-working-agent-args.js";

export async function runCustomWorkingProvider<TOutput extends PlainObject>(options: {
  readonly config: TrailStepConfig;
  readonly step: AgentStepRequestConfig<PlainObject, TOutput>;
  readonly role: WorkflowAgentRole;
  readonly cwd: string;
  readonly tmpDir?: string;
  readonly runner?: WorkingAgentProcessRunner;
  /** Whether working-agent child stderr mirrors to host stderr or is capture-only. */
  readonly providerStderrMode?: "mirror" | "capture";
  /** Environment consulted for Windows PATH resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly target: TrailStepAgentTarget;
  /** 1-based position of this target in the fallback chain (A2b). Defaults to 1 for direct/legacy calls. */
  readonly targetOrdinal?: number;
  /** 1-based process-level spawn retry for the work phase (A2b). Defaults to 1 for direct/legacy calls. */
  readonly workSpawnTry?: number;
  /** Explicit A2b dispatch context for provenance on working-agent events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Borrowed ephemeral failure-correlation parent (owned by the command). */
  readonly spawnFailureScope?: SpawnFailureScope;
  readonly files: WorkingAgentFiles;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly progress?: AgentProgressTracker;
  readonly emit: (event: Event) => Promise<void>;
  readonly runId: string;
  readonly workflowId: string;
}): Promise<TOutput> {
  throwIfSignalAborted(options.signal);
  const agentConfig = options.config.customProviders[options.target.provider];
  if (!agentConfig) {
    throw new TrailStepFailureError({
      code: "agent_provider_unavailable",
      message: `Working agent target '${options.target.provider}' does not reference a configured custom agent.`,
      details: { provider: options.target.provider },
    });
  }

  const thinking = options.target.thinking ?? options.role.thinking;
  // Legacy customProviders.<name>.env/cwd are part of the provider config
  // contract; apply them to the working child so workflow steps behave like
  // standalone launches. Provider env overrides inherited values, and cwd is
  // resolved against the step execution cwd.
  const providerCwd =
    agentConfig.cwd === undefined ? options.cwd : resolve(options.cwd, agentConfig.cwd);
  const providerEnv =
    agentConfig.env === undefined ? undefined : { ...definedEnv(options.env), ...agentConfig.env };
  const childEnv =
    options.tmpDir === undefined
      ? providerEnv
      : withTrailstepTmpDirEnv(providerEnv ?? options.env, options.tmpDir);
  const args = buildWorkingAgentArgs({
    argv: options.target.args ?? agentConfig.args,
    promptFile: options.files.promptFile,
    outputFile: options.files.outputFile,
    model: options.target.model,
    thinking,
  });

  const targetOrdinal = options.targetOrdinal ?? 1;
  const workSpawnTry = options.workSpawnTry ?? 1;
  const dispatchProvenance = options.dispatchProvenance;
  // Owned work-dispatch child: terminal catches record into it and forward to
  // the command-owned parent before it is closed. Successful work leaves the
  // parent empty. The correlation lifetime encloses the inner process
  // timer/listener cleanup below and output validation, but timers are never
  // extended through validation.
  const workScope = createSpawnFailureScope();
  const parentScope = options.spawnFailureScope;
  const recordAndForward = (error: unknown, spawnEventId: string): void => {
    workScope.record(error, spawnEventId);
    parentScope?.forward(error, workScope);
  };

  try {
    throwIfSignalAborted(options.signal);
    // Emit agent.spawned and retain the constructed event: its ID is the
    // actual-attempt anchor referenced by prompt/output/failure events.
    const spawnedEvent = createEvent({
      runId: options.runId,
      workflowId: options.workflowId,
      stepId: options.step.id,
      type: "agent.spawned",
      payload: {
        provider: options.target.provider,
        model: options.target.model,
        phase: "work",
        promptFile: options.files.promptFile,
        outputFile: options.files.outputFile,
        ...dispatchProvenanceFields(dispatchProvenance, { targetOrdinal, workSpawnTry }),
      },
    });
    await options.emit(spawnedEvent);
    const spawnEventId = spawnedEvent.id;

    // Emit agent.promptSent
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: options.step.id,
        type: "agent.promptSent",
        payload: {
          phase: "work",
          promptFile: options.files.promptFile,
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal,
            workSpawnTry,
            spawnEventId,
          }),
        },
      }),
    );

    let result: WorkingAgentProcessResult;
    // Link caller cancellation and the step timeout into one signal so a
    // timed-out run actually terminates the child process tree (the spawn
    // primitive kills on abort) instead of leaking it. The race rejection
    // below still covers runners that ignore the signal entirely. The timer is
    // always cleared on settle so idle timeouts cannot fire into later steps.
    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = (): void => controller.abort(options.signal?.reason);
    if (options.signal?.aborted === true) {
      controller.abort(options.signal?.reason);
    } else {
      options.signal?.addEventListener("abort", onCallerAbort, { once: true });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let spawnPromiseSettled: Promise<void> | undefined;
    try {
      throwIfSignalAborted(options.signal);
      // Custom binaries may also be npm .cmd shims on Windows; resolve to the
      // Node entrypoint (no-op on other platforms) so shell:false keeps working.
      const executable = await resolveCliCommandForSpawn({
        command: agentConfig.binary,
        args,
        env: childEnv ?? providerEnv ?? options.env,
      });
      if (controller.signal.aborted) {
        throw workflowCancellationFromSignal(controller.signal);
      }
      const spawnPromise = (options.runner ?? spawnWorkingAgentProcess)({
        command: executable.command,
        args: executable.args,
        cwd: providerCwd,
        shell: false,
        stdio: "inherit",
        promptFile: options.files.promptFile,
        outputFile: options.files.outputFile,
        ...(options.target.model === undefined ? {} : { model: options.target.model }),
        ...(options.providerStderrMode === undefined
          ? {}
          : { stderrMode: options.providerStderrMode }),
        signal: controller.signal,
        ...(childEnv === undefined ? {} : { env: childEnv }),
        ...(options.progress === undefined ? {} : { progress: options.progress }),
      });
      // Observes the spawn promise without changing what the caller awaits, so the timeout
      // branch below can wait for the child to actually die before it throws.
      spawnPromiseSettled = Promise.resolve(spawnPromise).then(
        () => undefined,
        () => undefined,
      );
      if (options.timeoutMs === undefined) {
        result = await spawnPromise;
      } else {
        result = await Promise.race([
          spawnPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              controller.abort();
              reject(new Error("working_agent_timeout"));
            }, options.timeoutMs);
          }),
        ]);
      }
    } catch (error) {
      if (timedOut || (error instanceof Error && error.message === "working_agent_timeout")) {
        // The race rejected on our timer, not on the child's exit. Give termination a bounded
        // moment to complete so the next target starts with a dead predecessor.
        if (spawnPromiseSettled !== undefined) {
          await withBoundedSettlement(spawnPromiseSettled, options.timeoutMs);
        }
        const timeoutFailure = new TrailStepFailureError({
          code: "agent_provider_timeout",
          message: `Working agent step ${options.step.id} target '${options.target.provider}' timed out after ${options.timeoutMs}ms.`,
          details: {
            target: options.target.provider,
            ...(options.target.model === undefined ? {} : { model: options.target.model }),
            timeoutMs: options.timeoutMs,
          },
        });
        recordAndForward(timeoutFailure, spawnEventId);
        throw timeoutFailure;
      }
      if (controller.signal.aborted) {
        // Caller (workflow timeout/cancellation) aborted the run: preserve
        // cancellation semantics instead of masking it as a spawn error, but
        // still reference the real spawn attempt via the side channel.
        recordAndForward(error, spawnEventId);
        throw error;
      }
      const spawnFailure = new TrailStepFailureError({
        code: "agent_provider_spawn_error",
        message: `Working agent step ${options.step.id} could not start target '${options.target.provider}'.`,
        details: {
          target: options.target.provider,
          ...(options.target.model === undefined ? {} : { model: options.target.model }),
          cause: errorMessage(error),
          ...(spawnErrorCodeFromError(error) === undefined
            ? {}
            : { spawnErrorCode: spawnErrorCodeFromError(error) }),
        },
      });
      recordAndForward(spawnFailure, spawnEventId);
      throw spawnFailure;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      options.signal?.removeEventListener("abort", onCallerAbort);
    }

    if (result.exitCode !== 0) {
      const exitFailure = new TrailStepFailureError({
        code: "agent_provider_failed",
        message: `Working agent step ${options.step.id} target '${options.target.provider}' exited with code ${result.exitCode}.`,
        details: {
          exitCode: result.exitCode,
          provider: agentConfig.binary,
          target: options.target.provider,
          ...(options.target.model === undefined ? {} : { model: options.target.model }),
        },
      });
      recordAndForward(exitFailure, spawnEventId);
      throw exitFailure;
    }

    // Emit agent.outputReceived
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: options.step.id,
        type: "agent.outputReceived",
        payload: {
          phase: "work",
          outputFile: options.files.outputFile,
          outputSize: await outputFileSize(options.files.outputFile),
          valid: true,
          ...dispatchProvenanceFields(dispatchProvenance, {
            targetOrdinal,
            workSpawnTry,
            spawnEventId,
          }),
        },
      }),
    );

    try {
      return await readWorkingAgentOutput({
        stepId: options.step.id,
        outputFile: options.files.outputFile,
        step: options.step,
      });
    } catch (error) {
      recordAndForward(error, spawnEventId);
      throw error;
    }
  } finally {
    workScope.close();
  }
}

function definedEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** Best-effort byte size for observability; never masks the main result. */
async function outputFileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}
