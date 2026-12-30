import { rm } from "node:fs/promises";
import type {
  TrailStepAgentTarget,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Event } from "../../../../../contracts/events/events.types.js";
import type {
  AgentProgressTracker,
  ProviderWorkingRunner,
  WorkingAgentProcessRunner,
} from "../../../../../contracts/process/process.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../../authoring/step/step.js";
import type { SpawnRetryPolicy } from "../../../../providers/targeting/targeting.js";
import { throwIfSignalAborted } from "../../../cancellation/cancellation.js";
import type { SpawnFailureScope } from "../../../dispatch-provenance/dispatch-provenance.js";
import type { WorkingAgentFiles } from "../../step-agent-files/step-agent-files.js";
import { runCustomWorkingProvider } from "./custom-provider/custom-provider.js";
import { runManifestWorkingProvider } from "./manifest-provider/manifest-provider.js";

export async function runWorkingAgentTargetAttempt<TOutput extends PlainObject>(options: {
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
  readonly stepIndex: number;
  readonly target: TrailStepAgentTarget;
  /** 1-based position of this target in the fallback chain (A2b). */
  readonly targetOrdinal: number;
  /** 1-based process-level spawn retry for the work phase (A2b). */
  readonly workSpawnTry: number;
  /** Explicit A2b dispatch context for provenance on working-agent events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Borrowed ephemeral failure-correlation parent (owned by the command). */
  readonly spawnFailureScope?: SpawnFailureScope;
  readonly files: WorkingAgentFiles;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly spawnRetry: SpawnRetryPolicy;
  readonly progress?: AgentProgressTracker;
  readonly emit: (event: Event) => Promise<void>;
  readonly runId: string;
}): Promise<TOutput> {
  throwIfSignalAborted(options.signal);
  // The previous attempt is terminated before this point (see agent-process/spawn-outcome:
  // close only resolves after the child has exited), so removing the artifacts here cannot
  // delete a file an orphaned agent is about to write.
  await rm(options.files.outputFile, { force: true });
  await rm(options.files.usageFile, { force: true });

  const registration = options.config.providers?.[options.target.provider];
  // Route through the unified provider manifest model whenever the provider is
  // registered there and has no legacy customProviders launch entry to prefer.
  // That includes a migrated legacy provider (`source.type ===
  // "legacy-custom-provider"` with customProviders removed) and package
  // providers.
  const legacyCustomProvider = options.config.customProviders?.[options.target.provider];
  if (
    registration !== undefined &&
    (registration.source.type !== "legacy-custom-provider" || legacyCustomProvider === undefined)
  ) {
    return runManifestWorkingProvider({
      config: options.config,
      step: options.step,
      role: options.role,
      cwd: options.cwd,
      ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
      runner: options.runner,
      env: options.env,
      ...(options.providerStderrMode === undefined
        ? {}
        : { providerStderrMode: options.providerStderrMode }),
      target: options.target,
      targetOrdinal: options.targetOrdinal,
      workSpawnTry: options.workSpawnTry,
      ...(options.dispatchProvenance === undefined
        ? {}
        : { dispatchProvenance: options.dispatchProvenance }),
      ...(options.spawnFailureScope === undefined
        ? {}
        : { spawnFailureScope: options.spawnFailureScope }),
      files: options.files,
      renderedPrompt: options.renderedPrompt,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      spawnRetry: options.spawnRetry,
      progress: options.progress,
      emit: options.emit,
      runId: options.runId,
      workflowId: options.workflowId,
    });
  }

  return runCustomWorkingProvider({
    config: options.config,
    step: options.step,
    role: options.role,
    cwd: options.cwd,
    ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
    runner: options.runner,
    env: options.env,
    ...(options.providerStderrMode === undefined
      ? {}
      : { providerStderrMode: options.providerStderrMode }),
    target: options.target,
    targetOrdinal: options.targetOrdinal,
    workSpawnTry: options.workSpawnTry,
    ...(options.dispatchProvenance === undefined
      ? {}
      : { dispatchProvenance: options.dispatchProvenance }),
    ...(options.spawnFailureScope === undefined
      ? {}
      : { spawnFailureScope: options.spawnFailureScope }),
    files: options.files,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    progress: options.progress,
    emit: options.emit,
    runId: options.runId,
    workflowId: options.workflowId,
  });
}
