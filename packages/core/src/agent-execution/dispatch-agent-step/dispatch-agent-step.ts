import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { TrailStepConfig } from "../../agent-targeting/targeting.types.js";
import type {
  ContinuationStepConfig,
  PromptTemplateSource,
} from "../../authoring/step/continuation.types.js";
import type { AgentPrompt } from "../../contracts/agents/agent-adapter.types.js";
import type { WorkflowAgentRole } from "../../contracts/agents/agent-role.types.js";
import type { DispatchProvenanceContext } from "../../contracts/dispatch-provenance/dispatch-provenance.types.js";
import { TrailStepFailureError } from "../../contracts/failures/failure.js";
import type { Schema } from "../../contracts/shapes/shape.types.js";
import type { PlainObject } from "../../json/json.js";
import { TRAILSTEP_DIR_NAME } from "../../runtime/artifacts/run-storage.js";
import { resolveStepArtifactPaths } from "../../runtime/artifacts/step-artifacts.js";
import { dispatchProvenanceFields } from "../../runtime/dispatch-provenance/dispatch-provenance.js";
import { createEvent } from "../../runtime/events/create-run-event.js";
import type { Event, RunWorkflowOptions } from "../../runtime/run-workflow/run-workflow.types.js";
import {
  renderAgentPrompt,
  runAgentStep,
} from "../adapter-agent/run-adapter-agent-step/run-adapter-agent-step.js";
import { runInteractiveAgentCommand } from "../interactive-agent/run-interactive-agent-command.js";
import { startAgentHeartbeat } from "../working-agent/agent-heartbeat.js";
import {
  type AgentLivenessSnapshot,
  createAgentProgressTracker,
} from "../working-agent/liveness/agent-progress-tracker.js";
import { runWorkingAgentCommand } from "../working-agent/run-working-agent-command.js";

/**
 * Runs a prompt phase's agent dispatch: resolves the workflow agent role,
 * renders the prompt, and executes it in adapter, working, or interactive
 * mode. Steps with no prompt phase are never dispatched at all; their do
 * phase receives the step input directly.
 */
export async function dispatchAgentStep(options: {
  readonly config: ContinuationStepConfig & {
    readonly prompt: NonNullable<ContinuationStepConfig["prompt"]>;
  };
  readonly outputSchema: Schema;
  readonly interactiveOutputMode: "session-file" | "json";
  readonly runId: string;
  readonly workflowId: string;
  readonly emit: (event: Event) => Promise<void>;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly runDir: string;
  readonly projectCwd: string;
  readonly cwd: string;
  readonly trailstepConfig: TrailStepConfig | undefined;
  readonly workingAgentProcessRunner: RunWorkflowOptions["workingAgentProcessRunner"];
  readonly providerWorkingRunner: RunWorkflowOptions["providerWorkingRunner"];
  readonly processRunner: RunWorkflowOptions["processRunner"];
  readonly stepIndex: number;
  /** Explicit A2b dispatch context (branch/step/attempt/cwd/phase) for provenance on agent events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Opt-in. Reports an `agent.stalled` event when the agent produces no output for this long. */
  readonly stallTimeoutMs?: number;
  /** Invoked once when the attempt is first observed as stalled. */
  readonly onAgentStalled?: (snapshot: AgentLivenessSnapshot) => void;
  readonly signal?: AbortSignal;
}): Promise<PlainObject> {
  const { config, outputSchema } = options;

  const resolvedRole = resolveWorkflowAgentRole({
    agent: config.agent,
    workflowAgents: options.workflowAgents,
    workflowId: options.workflowId,
    stepId: config.id,
  });

  const renderedPrompt = await resolvePromptSource(config.prompt, config.input, options.projectCwd);
  const agentMode = config.mode ?? "working";

  const agentStep = {
    kind: "agent" as const,
    id: config.id,
    output: outputSchema,
    prompt: renderedPrompt,
    requirements: resolvedRole.role,
    adapter: config.adapter,
    timeout: config.timeout,
  };

  if (!options.trailstepConfig && config.adapter === undefined) {
    throwMissingAgentConfig({
      workflowId: options.workflowId,
      stepId: config.id,
      agent: resolvedRole.roleName,
      mode: agentMode,
    });
  }

  if (options.trailstepConfig && agentMode === "interactive") {
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: config.id,
        type: "interactive.sessionStarted",
        payload: {
          roleName: resolvedRole.roleName,
          stepIndex: options.stepIndex,
          ...dispatchProvenanceFields(options.dispatchProvenance),
        },
      }),
    );
    const artifactPaths = resolveStepArtifactPaths({
      runDir: options.runDir,
      stepId: config.id,
      stepIndex: options.stepIndex,
    });
    const interactiveResult = await runInteractiveAgentCommand({
      config: options.trailstepConfig,
      workflowId: options.workflowId,
      roleName: resolvedRole.roleName,
      role: resolvedRole.role,
      stepId: config.id,
      renderedPrompt,
      runDir: options.runDir,
      cwd: options.cwd,
      runner: options.processRunner,
      outputSchema,
      outputMode: options.interactiveOutputMode,
      artifactPaths,
      signal: options.signal,
    });
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        stepId: config.id,
        type: "interactive.sessionCompleted",
        payload: {
          exitCode: interactiveResult.exitCode,
          outputMode: options.interactiveOutputMode,
          stepDir: artifactPaths.runRelativeStepDir,
          ...dispatchProvenanceFields(options.dispatchProvenance),
        },
      }),
    );
    return interactiveResult.output;
  }

  const progress = createAgentProgressTracker();
  const heartbeat = startAgentHeartbeat({
    emit: options.emit,
    runId: options.runId,
    workflowId: options.workflowId,
    stepId: config.id,
    describe: () => `Agent step ${config.id}`,
    tracker: progress,
    // Only the working path spawns a child process, so a stall is only
    // meaningful (and only wired to real output) for that mode.
    ...(agentMode !== "working" || options.stallTimeoutMs === undefined
      ? {}
      : { stallTimeoutMs: options.stallTimeoutMs }),
    onStall: (snapshot) => {
      options.onAgentStalled?.(snapshot);
    },
  });

  try {
    if (options.trailstepConfig && agentMode === "working") {
      return await runWorkingAgentCommand({
        config: options.trailstepConfig,
        workflowId: options.workflowId,
        roleName: resolvedRole.roleName,
        role: resolvedRole.role,
        step: agentStep,
        renderedPrompt,
        runDir: options.runDir,
        cwd: options.cwd,
        runner: options.workingAgentProcessRunner,
        providerWorkingRunner: options.providerWorkingRunner,
        onTargetAttempt: async (target) => {
          await options.emit(
            createEvent({
              runId: options.runId,
              workflowId: options.workflowId,
              stepId: config.id,
              type: "step.progress",
              payload: {
                message: `agent ${resolvedRole.roleName} via ${target.provider}${
                  target.model === undefined ? "" : ` ${target.model}`
                }`,
              },
            }),
          );
        },
        stepIndex: options.stepIndex,
        ...(options.dispatchProvenance === undefined
          ? {}
          : { dispatchProvenance: options.dispatchProvenance }),
        signal: options.signal,
        emit: options.emit,
        runId: options.runId,
        progress,
      });
    }

    return await runAgentStep({
      step: agentStep,
      input: config.input,
      runDir: options.runDir,
      stepIndex: options.stepIndex,
      onToolCall: async (toolCall) => {
        await options.emit(
          createEvent({
            runId: options.runId,
            workflowId: options.workflowId,
            stepId: config.id,
            type: "agent.toolCall",
            payload: {
              ...toolCall,
              ...dispatchProvenanceFields(options.dispatchProvenance),
            },
          }),
        );
      },
    });
  } finally {
    heartbeat.stop();
  }
}

/**
 * Resolves a step's prompt source to a rendered string. A `promptTemplate(...)`
 * source is read from disk relative to the workflow/project `cwd`; a thrown/rejected
 * read propagates up through the same try/catch that already wraps step
 * dispatch, so an unreadable file becomes a normal step failure. Any other
 * source (string or callback) renders synchronously via `renderAgentPrompt`.
 */
export async function resolvePromptSource<TInput extends PlainObject>(
  source: AgentPrompt<TInput> | PromptTemplateSource,
  input: TInput,
  cwd: string,
): Promise<string> {
  if (isPromptTemplateSource(source)) {
    return await readFile(resolve(cwd, source.path), "utf8");
  }

  return renderAgentPrompt(source, input);
}

function isPromptTemplateSource(
  source: AgentPrompt<PlainObject> | PromptTemplateSource,
): source is PromptTemplateSource {
  return typeof source === "object" && source !== null && source.kind === "promptTemplate";
}

function throwMissingAgentConfig(options: {
  readonly workflowId: string;
  readonly stepId: string;
  readonly agent: string;
  readonly mode: "working" | "interactive";
}): never {
  throw new TrailStepFailureError({
    code: "missing_agent_config",
    message: `Missing ${TRAILSTEP_DIR_NAME}/config.json: workflow ${options.workflowId} step ${options.stepId} needs configured ${options.mode} agent '${options.agent}'.`,
    details: {
      workflowId: options.workflowId,
      stepId: options.stepId,
      agent: options.agent,
      mode: options.mode,
    },
  });
}

const DEFAULT_AGENT_ROLE_NAME = "default";

const BUILTIN_DEFAULT_AGENT_ROLE: WorkflowAgentRole = { size: "default" };

/**
 * A step's `.agent` is optional. With none given, falls back to
 * `workflow.agents.default` if the workflow declares one, else a builtin
 * `{ size: "default" }` role — which `resolveAgentTargets` in turn resolves
 * against `.trailstep/config.json`'s unified `agents.default` mapping. An explicit `.agent(...)` naming an undeclared
 * role is still a hard error (typo protection).
 */
export function resolveWorkflowAgentRole(options: {
  readonly agent: string | undefined;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowId: string;
  readonly stepId: string;
}): { readonly role: WorkflowAgentRole; readonly roleName: string } {
  const roleName = options.agent ?? DEFAULT_AGENT_ROLE_NAME;
  const role = options.workflowAgents[roleName];

  if (role) {
    return { role, roleName };
  }

  if (options.agent === undefined) {
    return { role: BUILTIN_DEFAULT_AGENT_ROLE, roleName: DEFAULT_AGENT_ROLE_NAME };
  }

  throw new TrailStepFailureError({
    code: "agent_role_unknown",
    message: `Step ${options.stepId} references unknown agent role '${options.agent}' in workflow ${options.workflowId}. Declare workflow.agents.${options.agent} before referencing it with step agent.`,
    details: {
      workflowId: options.workflowId,
      stepId: options.stepId,
      agent: options.agent,
      declaredAgents: Object.keys(options.workflowAgents),
    },
  });
}
