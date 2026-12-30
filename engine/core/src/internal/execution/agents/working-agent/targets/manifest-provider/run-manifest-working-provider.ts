import type {
  ProviderHygieneArgs,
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
import type { PlainObject } from "../../../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../../../authoring/step/step.js";
import { buildProviderHygieneArgs } from "../../../../../providers/manifests/manifests.js";
import {
  resolveSpawnRetryPolicy,
  type SpawnRetryPolicy,
} from "../../../../../providers/targeting/targeting.js";
import { createEvent } from "../../../../../run-store/events/events.js";
import { throwIfSignalAborted } from "../../../../cancellation/cancellation.js";
import {
  createSpawnFailureScope,
  dispatchProvenanceFields,
  type SpawnFailureScope,
} from "../../../../dispatch-provenance/dispatch-provenance.js";
import { resolveExecutionPolicy } from "../../../../policy/policy.js";
import { renderCustomProviderArgs } from "../../../agent-process/agent-process.js";
import type { WorkingAgentFiles } from "../../../step-agent-files/step-agent-files.js";
import { readWorkingAgentOutput } from "../../../step-agent-output/step-agent-output.js";
import { appendStderrArtifact } from "../../attempts/attempts.js";
import { detectProviderRateLimit, providerRateLimitFailure } from "../../failures/failures.js";
import { defaultManifestWorkingArgs, optionalNonEmptyString } from "./manifest-working-args.js";
import { resolveManifestWorkingChildEnv } from "./manifest-working-child-env.js";
import { writeCapturedStdoutOutput } from "./manifest-working-output.js";
import {
  outputFileSize,
  resolveManifestWorkingCwd,
  resolveManifestWorkingEnv,
  spawnManifestPhase,
  tailString,
} from "./manifest-working-spawn.js";
import { runTwoPhaseManifestWorking } from "./manifest-working-two-phase.js";

export async function runManifestWorkingProvider<TOutput extends PlainObject>(options: {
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
  readonly renderedPrompt: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly spawnRetry?: SpawnRetryPolicy;
  readonly progress?: AgentProgressTracker;
  readonly emit: (event: Event) => Promise<void>;
  readonly runId: string;
  readonly workflowId: string;
}): Promise<TOutput> {
  throwIfSignalAborted(options.signal);
  const registration = options.config.providers?.[options.target.provider];
  const manifest = registration?.manifest;
  const working = manifest?.working;

  if (
    manifest === undefined ||
    working === undefined ||
    !working.supported ||
    working.command === undefined
  ) {
    throw new TrailStepFailureError({
      code: "agent_provider_unavailable",
      message: `Working agent target '${options.target.provider}' does not reference a supported manifest working provider.`,
      details: { provider: options.target.provider },
    });
  }

  const thinking = options.target.thinking ?? options.role.thinking;
  const model = optionalNonEmptyString(options.target.model);
  const providerCwd = resolveManifestWorkingCwd(options.cwd, manifest);
  const providerEnv = resolveManifestWorkingEnv(options.env, manifest);
  const childEnv = resolveManifestWorkingChildEnv(options.env, providerEnv, options.tmpDir);
  const spawnRetry =
    options.spawnRetry ??
    resolveSpawnRetryPolicy({
      workflow: options.config.workflows?.[options.workflowId]?.settings?.spawnRetry,
      global: options.config.settings?.spawnRetry,
    });

  // Execution (hygiene) context: step > workflow config > global config >
  // role, merged field by field. Omitted execution (or a hygiene-less
  // manifest) renders no hygiene args at all, preserving current provider
  // behavior byte-for-byte. Invalid blocks (including invalid config blocks)
  // fail fast before any provider process is spawned.
  const execution = resolveExecutionPolicy({
    role: options.role.execution,
    step: options.step.execution,
    global: {
      path: "settings.execution",
      block: options.config.settings?.execution,
    },
    workflow: {
      path: `workflows.${options.workflowId}.settings.execution`,
      block: options.config.workflows?.[options.workflowId]?.settings?.execution,
    },
  });
  const hygieneArgs: ProviderHygieneArgs =
    execution === undefined
      ? {}
      : buildProviderHygieneArgs({
          execution,
          hygiene: manifest.hygiene,
        });

  const followUp = working.followUp;
  if (followUp?.supported === true) {
    return runTwoPhaseManifestWorking({
      options,
      manifest,
      working,
      followUp,
      extractOutputHook: registration?.manifest.hooks?.extractOutput,
      thinking,
      model,
      hygieneArgs,
      spawnRetry,
      timeoutMs: options.timeoutMs,
      targetOrdinal: options.targetOrdinal ?? 1,
      workSpawnTry: options.workSpawnTry ?? 1,
      ...(options.dispatchProvenance === undefined
        ? {}
        : { dispatchProvenance: options.dispatchProvenance }),
      ...(options.spawnFailureScope === undefined
        ? {}
        : { spawnFailureScope: options.spawnFailureScope }),
    });
  }

  const args = renderCustomProviderArgs({
    argv:
      working.args ??
      defaultManifestWorkingArgs({
        manifest,
        promptFile: options.files.promptFile,
        outputFile: options.files.outputFile,
        model,
        thinking,
      }),
    values: {
      promptFile: options.files.promptFile,
      outputFile: options.files.outputFile,
      ...(model === undefined ? {} : { model }),
      ...(thinking === undefined ? {} : { thinking }),
      ...hygieneArgs,
    },
    errorCode: "agent_provider_invalid",
    commandDescription: "Manifest working provider command",
  });
  const captureStdout = working.output?.style !== "provider-output-file";
  const targetOrdinal = options.targetOrdinal ?? 1;
  const workSpawnTry = options.workSpawnTry ?? 1;
  const dispatchProvenance = options.dispatchProvenance;
  const parentScope = options.spawnFailureScope;

  throwIfSignalAborted(options.signal);
  const spawnedEvent = createEvent({
    runId: options.runId,
    workflowId: options.workflowId,
    stepId: options.step.id,
    type: "agent.spawned",
    payload: {
      provider: options.target.provider,
      model,
      phase: "work",
      promptFile: options.files.promptFile,
      outputFile: options.files.outputFile,
      ...dispatchProvenanceFields(dispatchProvenance, { targetOrdinal, workSpawnTry }),
    },
  });
  await options.emit(spawnedEvent);
  const spawnEventId = spawnedEvent.id;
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

  // Owned work-dispatch child for post-spawn failures only. Created after the
  // spawn/prompt emits so pre-spawn emit failures stay uncorrelated.
  const workScope = createSpawnFailureScope();
  try {
    const result = await spawnManifestPhase({
      phase: "work",
      stepId: options.step.id,
      provider: options.target.provider,
      command: working.command,
      args,
      cwd: providerCwd,
      model,
      promptFile: options.files.promptFile,
      outputFile: options.files.outputFile,
      stdio: captureStdout ? "pipe" : "inherit",
      runner: options.runner,
      ...(options.providerStderrMode === undefined
        ? {}
        : { providerStderrMode: options.providerStderrMode }),
      env: childEnv ?? providerEnv ?? options.env,
      ...(childEnv === undefined ? {} : { childEnv }),
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      ...(options.progress === undefined ? {} : { progress: options.progress }),
    });

    if (result.exitCode !== 0) {
      const stderrTail = tailString(result.stderr);
      await appendStderrArtifact(
        options.files.stderrFile,
        { phase: "work", exitCode: result.exitCode },
        result.stderr,
      );
      throw new TrailStepFailureError({
        code: "agent_provider_failed",
        message: `Working agent step ${options.step.id} target '${options.target.provider}' exited with code ${result.exitCode}.`,
        details: {
          phase: "work",
          exitCode: result.exitCode,
          provider: working.command,
          target: options.target.provider,
          ...(model === undefined ? {} : { model }),
          ...(stderrTail === undefined ? {} : { stderrTail }),
        },
      });
    }

    // A provider CLI can exit 0 and still report a rate limit as its answer
    // (`is_error: true` / a JSONL transcript with `stopReason: "error"`).
    // Surface that as the transient provider failure it is instead of letting
    // envelope parsing report invalid output and consume the target chain.
    const singlePhaseRateLimit =
      detectProviderRateLimit(
        (result as WorkingAgentProcessResult & { readonly stdout?: string }).stdout,
      ) ?? detectProviderRateLimit(result.stderr, { rawErrorChannel: true });
    if (singlePhaseRateLimit !== undefined) {
      throw providerRateLimitFailure({
        stepId: options.step.id,
        target: options.target.provider,
        phase: "work",
        attempts: 1,
        detail: singlePhaseRateLimit,
        provider: working.command ?? options.target.provider,
        ...(model === undefined ? {} : { model }),
      });
    }

    await writeCapturedStdoutOutput({
      provider: options.target.provider,
      stepId: options.step.id,
      outputFile: options.files.outputFile,
      captureMode: options.step.output.captureMode,
      stdout: (result as WorkingAgentProcessResult & { readonly stdout?: string }).stdout,
      output: working.output,
      extractOutputHook: registration?.manifest.hooks?.extractOutput,
    });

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

    return await readWorkingAgentOutput({
      stepId: options.step.id,
      outputFile: options.files.outputFile,
      step: options.step,
    });
  } catch (error) {
    // Link every post-spawn failure from this attempt to its actual
    // `agent.spawned` event via the ephemeral side channel, so outer seams
    // can reference it on `agent.attemptFailed` provenance without replacing
    // the thrown error or touching failure.details. The exact thrown value
    // (structured, cancellation, frozen, or primitive) propagates unchanged.
    workScope.record(error, spawnEventId);
    parentScope?.forward(error, workScope);
    throw error;
  } finally {
    workScope.close();
  }
}
