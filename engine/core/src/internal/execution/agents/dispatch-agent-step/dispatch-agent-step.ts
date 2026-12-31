import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentPrompt, WorkflowAgentRole } from "../../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { AgentLivenessSnapshot } from "../../../../contracts/process/process.types.js";
import type { RunRuntimeOptions } from "../../../../contracts/run-context/run-context.types.js";
import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import { TRAILSTEP_DIR_NAME } from "../../../../contracts/trailstep/trailstep.js";
import { isPlainObject, type PlainObject } from "../../../../json/json.js";
import type { ContinuationStepConfig, PromptTemplateSource } from "../../../authoring/step/step.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../run-store/events/events.js";
import { dispatchProvenanceFields } from "../../dispatch-provenance/dispatch-provenance.js";
import { renderAgentPrompt, runAgentStep } from "../adapter-agent/adapter-agent.js";
import { runInteractiveAgentCommand } from "../agent-process/agent-process.js";
import { createAgentProgressTracker } from "../working-agent/liveness/liveness.js";
import { runWorkingAgentCommand, startAgentHeartbeat } from "../working-agent/working-agent.js";

export type PromptDispatchMode =
  | { readonly kind: "working" }
  | { readonly kind: "interactive"; readonly outputMode: "session-file" | "json" };

/**
 * The single prompt dispatch-mode selector: decides working vs interactive
 * mode and, for interactive prompts, whether output is read from the session
 * file (`session-file`) or a structured JSON payload (`json`).
 */
export function resolvePromptDispatchMode(config: {
  readonly mode?: "working" | "interactive";
  readonly output?: unknown;
}): PromptDispatchMode {
  if ((config.mode ?? "working") !== "interactive") {
    return { kind: "working" };
  }
  return {
    kind: "interactive",
    outputMode: config.output === undefined ? "session-file" : "json",
  };
}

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
  /** The one runtime-options carrier (run/emit/policies/runners/env) for this dispatch. */
  readonly runtime: RunRuntimeOptions;
  readonly workflowId: string;
  /** Resolved execution cwd for this dispatch; overrides runtime.cwd when a step overrides cwd. */
  readonly cwd: string;
  readonly stepIndex: number;
  /** Explicit A2b dispatch context (branch/step/attempt/cwd/phase) for provenance on agent events. */
  readonly dispatchProvenance?: DispatchProvenanceContext;
  /** Opt-in. Reports an `agent.stalled` event when the agent produces no output for this long. */
  readonly stallTimeoutMs?: number;
  /** Invoked once when the attempt is first observed as stalled. */
  readonly onAgentStalled?: (snapshot: AgentLivenessSnapshot) => void;
  readonly signal?: AbortSignal;
}): Promise<PlainObject> {
  const { config, outputSchema, runtime } = options;

  const resolvedRole = resolveWorkflowAgentRole({
    agent: config.agent,
    workflowAgents: runtime.workflowAgents,
    workflowId: options.workflowId,
    stepId: config.id,
  });

  const role = withPromptExecutionOverride(resolvedRole.role, config.execution, config.input);
  const renderedPrompt = await resolvePromptSource(config.prompt, config.input, runtime.projectCwd);
  const dispatchMode = resolvePromptDispatchMode(config);
  const agentMode = dispatchMode.kind;

  if (config.requiresHumanTurn === true && dispatchMode.kind !== "interactive") {
    throw new TrailStepFailureError({
      code: "requires_human_turn_interactive_only",
      message: `Step ${config.id} sets requiresHumanTurn but is not an interactive step. Set mode: "interactive" or remove requiresHumanTurn.`,
      details: { workflowId: options.workflowId, stepId: config.id, mode: agentMode },
    });
  }

  const agentStep = {
    kind: "agent" as const,
    id: config.id,
    output: outputSchema,
    prompt: renderedPrompt,
    requirements: role,
    adapter: config.adapter,
    timeout: config.timeout,
  };

  if (!runtime.trailstepConfig && config.adapter === undefined) {
    throwMissingAgentConfig({
      workflowId: options.workflowId,
      stepId: config.id,
      agent: resolvedRole.roleName,
      mode: dispatchMode.kind,
    });
  }

  if (runtime.trailstepConfig && dispatchMode.kind === "interactive") {
    await runtime.emit(
      createEvent({
        runId: runtime.runId,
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
      runDir: runtime.runDir,
      stepId: config.id,
      stepIndex: options.stepIndex,
    });
    const interactiveResult = await runInteractiveAgentCommand({
      config: runtime.trailstepConfig,
      workflowId: options.workflowId,
      roleName: resolvedRole.roleName,
      role,
      stepId: config.id,
      renderedPrompt,
      runDir: runtime.runDir,
      cwd: options.cwd,
      ...(runtime.tmpDir === undefined ? {} : { tmpDir: runtime.tmpDir }),
      runner: runtime.processRunner,
      env: runtime.env,
      outputSchema,
      outputMode: dispatchMode.outputMode,
      requiresHumanTurn: config.requiresHumanTurn === true,
      ...(runtime.interactiveAttached === undefined
        ? {}
        : { attached: runtime.interactiveAttached }),
      artifactPaths,
      signal: options.signal,
    });
    await runtime.emit(
      createEvent({
        runId: runtime.runId,
        workflowId: options.workflowId,
        stepId: config.id,
        type: "interactive.sessionCompleted",
        payload: {
          exitCode: interactiveResult.exitCode,
          outputMode: dispatchMode.outputMode,
          stepDir: artifactPaths.runRelativeStepDir,
          ...dispatchProvenanceFields(options.dispatchProvenance),
        },
      }),
    );
    return interactiveResult.output;
  }

  const progress = createAgentProgressTracker();
  const heartbeat = startAgentHeartbeat({
    emit: runtime.emit,
    runId: runtime.runId,
    workflowId: options.workflowId,
    stepId: config.id,
    describe: () => `Agent step ${config.id}`,
    env: runtime.env,
    tracker: progress,
    // Only the working path spawns a child process, so a stall is only
    // meaningful (and only wired to real output) for that mode.
    ...(dispatchMode.kind !== "working" || options.stallTimeoutMs === undefined
      ? {}
      : { stallTimeoutMs: options.stallTimeoutMs }),
    onStall: (snapshot) => {
      options.onAgentStalled?.(snapshot);
    },
  });

  try {
    if (runtime.trailstepConfig && dispatchMode.kind === "working") {
      return await runWorkingAgentCommand({
        config: runtime.trailstepConfig,
        workflowId: options.workflowId,
        roleName: resolvedRole.roleName,
        role,
        step: agentStep,
        renderedPrompt,
        runDir: runtime.runDir,
        cwd: options.cwd,
        tmpDir: runtime.tmpDir,
        runner: runtime.workingAgentProcessRunner,
        providerWorkingRunner: runtime.providerWorkingRunner,
        providerStderrMode: runtime.providerStderrMode,
        env: runtime.env,
        onTargetAttempt: async (target) => {
          await runtime.emit(
            createEvent({
              runId: runtime.runId,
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
        emit: runtime.emit,
        runId: runtime.runId,
        progress,
      });
    }

    return await runAgentStep({
      step: agentStep,
      input: config.input,
      runDir: runtime.runDir,
      stepIndex: options.stepIndex,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      onToolCall: async (toolCall) => {
        await runtime.emit(
          createEvent({
            runId: runtime.runId,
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

function withPromptExecutionOverride<TInput extends PlainObject>(
  role: WorkflowAgentRole,
  execution: ContinuationStepConfig<TInput>["execution"],
  input: TInput,
): WorkflowAgentRole {
  if (execution === undefined) {
    return role;
  }
  const resolved = typeof execution === "function" ? execution(input) : execution;
  if (resolved === undefined) {
    return role;
  }
  if (!isPlainObject(resolved)) {
    throw new TrailStepFailureError({
      code: "agent_execution_invalid",
      message: "Prompt execution override must resolve to a plain object.",
      details: {
        diagnostics: [
          `execution must be a plain object when present (received ${describeExecutionValue(resolved)}).`,
        ],
      },
    });
  }
  return { ...role, execution: resolved };
}

function describeExecutionValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "an array";
  }
  return typeof value;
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
