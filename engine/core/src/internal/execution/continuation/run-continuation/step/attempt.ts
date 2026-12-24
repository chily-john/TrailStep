import type { DispatchProvenanceContext } from "../../../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { RunRuntimeOptions } from "../../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import type { StallPolicy, TimeoutPolicy } from "../../../../authoring/policies/policies.js";
import type { ContinuationResult, StepNode } from "../../../../authoring/step/step.js";
import { isFailNode } from "../../../../authoring/step/step.js";
import { resolveStepArtifactPaths } from "../../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../../run-store/events/events.js";
import { withStepContext } from "../../../../run-store/run-context/run-context.js";
import { dispatchAgentStep } from "../../../agents/agents.js";
import { readCancellationMarker } from "../../../cancellation/cancellation.js";
import { resolveStepOutputSchema } from "../../resolve-step-output-schema/resolve-step-output-schema.js";
import { handleResumedWaitPhase, handleWaitPhase } from "../wait/wait.js";
import { shapeContinuationNode } from "./result-shaping.js";
import type {
  ResumeWaitOptions,
  RunContinuationResult,
  StepPostContinuations,
} from "./step.types.js";
import {
  resolveDisplayPayload,
  resolveStepExecutionCwd,
  runStepPhases,
  runWithStepControl,
  throwIfStepTimedOut,
} from "./step-phases/step-phases.js";

export type StepAttemptOutcome =
  | { readonly kind: "next"; readonly node: ContinuationResult; readonly source: string }
  | { readonly kind: "result"; readonly result: RunContinuationResult };

export interface StepAttemptContext {
  readonly runtime: RunRuntimeOptions;
  readonly stepNode: StepNode;
  readonly resumeWait: ResumeWaitOptions | undefined;
  readonly stepIndex: number;
  /** Durable scheduler branch executing this step, when running under the scheduler (A2b). */
  readonly branchId?: string;
  readonly workflowId: string;
  /** Internal scheduler execution signal for cancellation-aware steps. */
  readonly executionSignal?: AbortSignal;
  readonly returnContinuationArrays?: boolean;
  readonly timeoutPolicy: TimeoutPolicy;
  readonly stallPolicy: StallPolicy;
  readonly maxSubPrompts: unknown;
  readonly hasPrompt: boolean;
  readonly attempt: number;
  readonly initialAttempt: number;
  readonly attemptWaitOutputs: Record<string, PlainObject>;
  readonly splitPostContinuations: (
    postContinuation: import("./step.types.js").ContinuationPostHandler | undefined,
  ) => StepPostContinuations;
}

/**
 * Runs a single attempt of a step: resolves the step cwd and artifacts, runs
 * the phase pipeline under timeout/cancellation control, and shapes the
 * attempt outcome (waiting, split, absolute, failure, or the next node).
 */
export async function runStepAttempt(context: StepAttemptContext): Promise<StepAttemptOutcome> {
  const { runtime, stepNode } = context;
  const { config } = stepNode;
  const resumeWait = context.resumeWait;
  const currentWorkflowId = context.workflowId;
  const stepIndex = context.stepIndex;
  const timeoutPolicy = context.timeoutPolicy;
  const stallPolicy = context.stallPolicy;

  const stepCwd = await resolveStepExecutionCwd({
    stepId: config.id,
    workflowId: currentWorkflowId,
    defaultCwd: runtime.cwd,
    input: config.input,
    cwdInput: config.cwd,
  });
  const stepArtifacts = resolveStepArtifactPaths({
    runDir: runtime.runDir,
    stepId: config.id,
    stepIndex,
  });
  // A2b dispatch context for every agent dispatch in this attempt: the
  // authoritative scheduler branch, the allocated step index/artifact
  // identity, the runtime attempt, and the exact resolved execution cwd.
  // `promptPhaseIndex` is per-dispatch and merged in at the dispatch site.
  const stepDispatchContext: DispatchProvenanceContext = {
    ...(context.branchId === undefined ? {} : { branchId: context.branchId }),
    stepIndex,
    stepArtifactId: stepArtifacts.artifactStepId,
    stepAttempt: context.attempt,
    executionCwd: stepCwd,
  };

  const stepResult = await runWithStepControl({
    stepId: config.id,
    timeoutMs: timeoutPolicy.timeoutMs,
    ...(context.executionSignal === undefined ? {} : { executionSignal: context.executionSignal }),
    readCancellation: async () => await readCancellationMarker(runtime.runDir),
    run: async (signal) =>
      await withStepContext(
        config.id,
        stepArtifacts.stepDir,
        async () => {
          const phaseResult = await runStepPhases({
            stepNode,
            timeoutMs: timeoutPolicy.timeoutMs,
            signal,
            readCancellation: async () => await readCancellationMarker(runtime.runDir),
            sharedWaitOutputs: context.attemptWaitOutputs,
            ...(resumeWait === undefined || context.attempt > context.initialAttempt
              ? {}
              : {
                  resume: {
                    startPhaseIndex: resumeWait.phaseIndex,
                    phaseValue: resumeWait.phaseValue,
                    waitOutputs: resumeWait.waitOutputs,
                    seenWaitIds: resumeWait.seenWaitIds,
                    wait: resumeWait.wait,
                  },
                }),
            emitDisplay: async (phase, output, phaseIndex) => {
              const payload = await resolveDisplayPayload({
                phase,
                input: config.input,
                output,
                phaseIndex,
                stepId: config.id,
              });

              await runtime.emit(
                createEvent({
                  runId: runtime.runId,
                  workflowId: currentWorkflowId,
                  stepId: config.id,
                  type: "step.display",
                  payload,
                }),
              );
            },
            handleWait: async (phase, output, phaseIndex, waits, previousWaitId) => {
              return await handleWaitPhase({
                phase,
                input: config.input,
                output,
                waits,
                phaseIndex,
                previousWaitId,
                stepId: config.id,
                stepArtifactId: stepArtifacts.artifactStepId,
                runDir: runtime.runDir,
                runId: runtime.runId,
                workflowId: currentWorkflowId,
                emit: runtime.emit,
              });
            },
            handleResumedWait: async (wait) =>
              await handleResumedWaitPhase({
                wait,
                stepId: config.id,
                runDir: runtime.runDir,
                runId: runtime.runId,
                workflowId: currentWorkflowId,
                emit: runtime.emit,
              }),
            dispatchPrompt: async (phase, phaseIndex) => {
              const outputSchema = resolveStepOutputSchema(phase);
              if (!outputSchema) {
                throw new Error(`step ${config.id} with a prompt requires an output shape`);
              }

              const rawOutput = await dispatchAgentStep({
                config: { ...config, ...phase },
                outputSchema,
                runtime,
                workflowId: currentWorkflowId,
                cwd: stepCwd,
                stepIndex,
                dispatchProvenance: { ...stepDispatchContext, promptPhaseIndex: phaseIndex },
                ...(stallPolicy.stallTimeoutMs === undefined
                  ? {}
                  : { stallTimeoutMs: stallPolicy.stallTimeoutMs }),
                signal,
              });
              throwIfStepTimedOut(signal, config.id, timeoutPolicy.timeoutMs);
              const output = outputSchema.assert(rawOutput, `step ${config.id} output`);

              await runtime.emit(
                createEvent({
                  runId: runtime.runId,
                  workflowId: currentWorkflowId,
                  stepId: config.id,
                  type: "step.completed",
                  payload: { output },
                }),
              );

              return output;
            },
          });

          if (phaseResult.status === "waiting") {
            return phaseResult;
          }

          const nextNode = phaseResult.node;
          if (isFailNode(nextNode)) {
            await runtime.emit(
              createEvent({
                runId: runtime.runId,
                workflowId: currentWorkflowId,
                stepId: config.id,
                type: "step.failed",
                payload: { failure: nextNode.failure },
              }),
            );
            return phaseResult;
          }

          if (!context.hasPrompt) {
            // A no-prompt step's .do(...) IS its work — only report completion once it has
            // actually run without throwing or returning fail(...), matching the with-prompt
            // case's "step.completed means the step's own work succeeded" meaning.
            await runtime.emit(
              createEvent({
                runId: runtime.runId,
                workflowId: currentWorkflowId,
                stepId: config.id,
                type: "step.completed",
                payload: {},
              }),
            );
          }

          throwIfStepTimedOut(signal, config.id, timeoutPolicy.timeoutMs);
          return phaseResult;
        },
        {
          maxSubPrompts: context.maxSubPrompts,
          cwd: stepCwd,
          executionCwd: stepCwd,
          ...(context.branchId === undefined ? {} : { branchId: context.branchId }),
          stepIndex,
          stepArtifactId: stepArtifacts.artifactStepId,
          stepAttempt: context.attempt,
          signal,
        },
      ),
  });

  if (stepResult.status === "waiting") {
    return { kind: "result", result: stepResult };
  }

  const shaped = shapeContinuationNode(stepResult.node, {
    source: `step ${config.id}`,
    ...(context.returnContinuationArrays === undefined
      ? {}
      : { returnContinuationArrays: context.returnContinuationArrays }),
    splitPostContinuations: context.splitPostContinuations,
  });
  if (shaped.kind === "result") {
    if (
      shaped.result.status === "failure" &&
      (shaped.failureKind === "unsupported" || shaped.failureKind === "invalid")
    ) {
      await runtime.emit(
        createEvent({
          runId: runtime.runId,
          workflowId: currentWorkflowId,
          stepId: config.id,
          type: "step.failed",
          payload: { failure: shaped.result.failure },
        }),
      );
    }
    return { kind: "result", result: shaped.result };
  }
  return shaped;
}
