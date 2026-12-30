import { mkdir } from "node:fs/promises";
import type { AgentPrompt } from "../../../contracts/agents/agents.types.js";
import type { DispatchProvenanceContext } from "../../../contracts/dispatch-provenance/dispatch-provenance.js";
import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import { withTrailstepScratchInstruction } from "../../../contracts/trailstep/trailstep.js";
import type { PlainObject } from "../../../json/json.js";
import { normalizeShape } from "../../authoring/shape/shape.js";
import type { PromptTemplateSource, SubPromptOptions } from "../../authoring/step/step.js";
import { writePromptRecord, writeStepOutput } from "../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../run-store/events/events.js";
import { runContextStorage } from "../../run-store/run-context/run-context.js";
import {
  resolvePromptSource,
  resolveWorkflowAgentRole,
  runAgentStep,
  runWorkingAgentCommand,
} from "../agents/agents.js";
import {
  createDispatchProvenance,
  dispatchProvenanceFields,
  mergeDispatchProvenanceContext,
} from "../dispatch-provenance/dispatch-provenance.js";
import {
  findCompletedSubPromptEvent,
  fingerprintSubPrompt,
  type SubPromptInvocationIdentity,
} from "./replay/replay.js";
import {
  resolveSubPromptAgentFiles,
  resolveSubPromptArtifactPaths,
} from "./sub-prompt-artifacts.js";
import {
  emitSubPromptFailed,
  maxSubPromptsGuardError,
  subPromptFailureError,
  throwMissingSubPromptAgentConfig,
} from "./sub-prompt-failures.js";

function resolveMaxSubPrompts(value: unknown): number {
  if (value === undefined) {
    return 25;
  }

  if (Number.isInteger(value) && typeof value === "number" && value > 0) {
    return value;
  }

  throw new TrailStepFailureError({
    code: "invalid_max_sub_prompts",
    message: "maxSubPrompts must be a positive integer.",
  });
}

function subPromptInvocationIdentity(parentStep: {
  readonly branchId?: string;
  readonly stepIndex?: number;
  readonly stepArtifactId?: string;
  readonly stepAttempt?: number;
}): SubPromptInvocationIdentity | undefined {
  if (
    parentStep.branchId === undefined &&
    parentStep.stepIndex === undefined &&
    parentStep.stepArtifactId === undefined &&
    parentStep.stepAttempt === undefined
  ) {
    return undefined;
  }

  return {
    ...(parentStep.branchId === undefined ? {} : { branchId: parentStep.branchId }),
    ...(parentStep.stepIndex === undefined ? {} : { stepIndex: parentStep.stepIndex }),
    ...(parentStep.stepArtifactId === undefined
      ? {}
      : { stepArtifactId: parentStep.stepArtifactId }),
    ...(parentStep.stepAttempt === undefined ? {} : { stepAttempt: parentStep.stepAttempt }),
  };
}

export async function runSubPrompt<
  TInput extends PlainObject = PlainObject,
  TOutput extends PlainObject = PlainObject,
>(
  source: AgentPrompt<TInput> | PromptTemplateSource,
  options: SubPromptOptions<TOutput>,
  input?: TInput,
): Promise<TOutput> {
  const resolvedInput = (input ?? {}) as TInput;
  const context = runContextStorage.getStore();
  if (!context?.currentStep) {
    throw new TrailStepFailureError({
      code: "sub_prompt_outside_step_context",
      message: "subPrompt requires an active TrailStep step run context.",
    });
  }

  if (!context.workflowId || !context.workflowAgents || !context.cwd || !context.emit) {
    throw new TrailStepFailureError({
      code: "sub_prompt_context_unavailable",
      message: "subPrompt requires a full active TrailStep step run context.",
    });
  }

  const parentStep = context.currentStep;
  if (options.output === undefined) {
    throw new TrailStepFailureError({
      code: "sub_prompt_output_required",
      message: `subPrompt in step ${parentStep.id} with a prompt requires an output shape`,
    });
  }

  const outputSchema = normalizeShape(options.output);
  const ordinal = parentStep.nextSubPromptIndex();
  // A2b subprompt inheritance: explicit parent-step dispatch context
  // (branch / allocated step index + artifact identity / runtime attempt /
  // exact execution cwd), plus the subprompt's own ordinal. The synthetic
  // step ID and fingerprint/cache semantics below are unchanged.
  const subPromptDispatchContext: DispatchProvenanceContext = mergeDispatchProvenanceContext(
    {
      ...(parentStep.branchId === undefined ? {} : { branchId: parentStep.branchId }),
      ...(parentStep.stepIndex === undefined ? {} : { stepIndex: parentStep.stepIndex }),
      ...(parentStep.stepArtifactId === undefined
        ? {}
        : { stepArtifactId: parentStep.stepArtifactId }),
      ...(parentStep.stepAttempt === undefined ? {} : { stepAttempt: parentStep.stepAttempt }),
      executionCwd: parentStep.executionCwd ?? parentStep.cwd ?? context.cwd,
    },
    { parentStepId: parentStep.id, subPromptOrdinal: ordinal },
  );
  const subPromptProvenance = createDispatchProvenance(subPromptDispatchContext);
  const maxSubPrompts = resolveMaxSubPrompts(options.maxSubPrompts ?? parentStep.maxSubPrompts);
  if (ordinal > maxSubPrompts) {
    const failureError = maxSubPromptsGuardError(maxSubPrompts);
    await emitSubPromptFailed({
      context,
      parentStepId: parentStep.id,
      ordinal,
      failure: failureError.failure,
      ...(subPromptProvenance === undefined ? {} : { provenance: subPromptProvenance }),
    });
    throw failureError;
  }

  const authoredPrompt = await resolvePromptSource(
    source,
    resolvedInput,
    context.projectCwd ?? context.cwd,
  );
  const fingerprint = fingerprintSubPrompt({ input: resolvedInput, prompt: authoredPrompt });
  const renderedPrompt = withTrailstepScratchInstruction(authoredPrompt, context.tmpDir);
  const invocationIdentity = subPromptInvocationIdentity(parentStep);
  const cachedEvent = findCompletedSubPromptEvent(context.events?.() ?? [], {
    parentStepId: parentStep.id,
    ordinal,
    fingerprint,
    ...(invocationIdentity === undefined ? {} : { invocationIdentity }),
    ...(parentStep.replay?.kind === "completed-step" ? { allowLegacyEventMatching: true } : {}),
  });
  if (cachedEvent) {
    return outputSchema.assert(cachedEvent.payload.output, "subPrompt output");
  }

  const artifactPaths = resolveSubPromptArtifactPaths({
    runDir: context.path,
    stepDir: parentStep.dir,
    ordinal,
    fingerprint,
  });

  await mkdir(artifactPaths.subPromptDir, { recursive: true });
  await writePromptRecord({ promptFile: artifactPaths.promptFile, content: renderedPrompt });

  const resolvedRole = resolveWorkflowAgentRole({
    agent: options.agent,
    workflowAgents: context.workflowAgents,
    workflowId: context.workflowId,
    stepId: parentStep.id,
  });

  await context.emit(
    createEvent({
      runId: context.id,
      workflowId: context.workflowId,
      stepId: parentStep.id,
      type: "subPrompt.started",
      payload: {
        parentStepId: parentStep.id,
        ordinal,
        fingerprint,
        artifactPaths: artifactPaths.runRelative,
        ...dispatchProvenanceFields(subPromptDispatchContext),
      },
    }),
  );

  try {
    const agentStep = {
      kind: "agent" as const,
      id: `${parentStep.id}.subPrompt.${ordinal}`,
      output: outputSchema,
      prompt: renderedPrompt,
      requirements: resolvedRole.role,
      adapter: options.adapter,
    };

    if (!context.trailstepConfig && options.adapter === undefined) {
      throwMissingSubPromptAgentConfig({
        workflowId: context.workflowId,
        parentStepId: parentStep.id,
        subPromptId: agentStep.id,
        agent: resolvedRole.roleName,
      });
    }

    const rawOutput =
      context.trailstepConfig && options.adapter === undefined
        ? await runWorkingAgentCommand({
            config: context.trailstepConfig,
            workflowId: context.workflowId,
            roleName: resolvedRole.roleName,
            role: resolvedRole.role,
            step: agentStep,
            renderedPrompt,
            runDir: context.path,
            cwd: context.cwd,
            ...(context.tmpDir === undefined ? {} : { tmpDir: context.tmpDir }),
            runner: context.workingAgentProcessRunner,
            providerWorkingRunner: context.providerWorkingRunner,
            ...(context.providerStderrMode === undefined
              ? {}
              : { providerStderrMode: context.providerStderrMode }),
            env: context.env,
            stepIndex: ordinal,
            files: resolveSubPromptAgentFiles({
              runDir: context.path,
              stepDir: parentStep.dir,
              ordinal,
              fingerprint,
            }),
            emit: context.emit,
            runId: context.id,
            dispatchProvenance: subPromptDispatchContext,
            ...(parentStep.signal === undefined ? {} : { signal: parentStep.signal }),
          })
        : await runAgentStep({
            step: agentStep,
            input: resolvedInput,
            ...(parentStep.signal === undefined ? {} : { signal: parentStep.signal }),
            onToolCall: async (toolCall) => {
              await context.emit?.(
                createEvent({
                  runId: context.id,
                  workflowId: context.workflowId ?? "",
                  stepId: parentStep.id,
                  type: "agent.toolCall",
                  payload: {
                    ...toolCall,
                    ...dispatchProvenanceFields(subPromptDispatchContext),
                  },
                }),
              );
            },
          });

    const output = outputSchema.assert(rawOutput, "subPrompt output");
    await writeStepOutput({
      outputFile: artifactPaths.outputFile,
      content: `${JSON.stringify(output, null, 2)}\n`,
    });

    await context.emit(
      createEvent({
        runId: context.id,
        workflowId: context.workflowId,
        stepId: parentStep.id,
        type: "subPrompt.completed",
        payload: {
          parentStepId: parentStep.id,
          ordinal,
          fingerprint,
          output,
          artifactPaths: artifactPaths.runRelative,
          ...dispatchProvenanceFields(subPromptDispatchContext),
        },
      }),
    );

    return output;
  } catch (error) {
    const failureError = subPromptFailureError(error);
    await emitSubPromptFailed({
      context,
      parentStepId: parentStep.id,
      ordinal,
      fingerprint,
      artifactPaths: artifactPaths.runRelative,
      failure: failureError.failure,
      ...(subPromptProvenance === undefined ? {} : { provenance: subPromptProvenance }),
    });
    throw failureError;
  }
}
