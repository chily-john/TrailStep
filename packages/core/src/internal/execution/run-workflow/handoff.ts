import type {
  TimeoutPolicyInput,
  TrailStepConfig,
  WorkflowAgentRole,
} from "../../../contracts/agents/agents.types.js";
import type { Event } from "../../../contracts/events/events.types.js";
import type { InteractiveProcessRunner } from "../../../contracts/process/process.types.js";
import type {
  RunContextProviderWorkingRunner,
  RunContextWorkingAgentProcessRunner,
} from "../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../json/json.js";
import type { ContinuationResult } from "../../authoring/step/step.js";
import type { Workflow } from "../../authoring/workflow/workflow.js";
import {
  type ResumeWaitOptions,
  type RunContinuationResult,
  runContinuation,
} from "../continuation/continuation.js";
import {
  createResumedBranchEventDecorator,
  persistBranchWait,
  type RunWorkflowTrackRetryOptions,
  runRootContinuationArrayScheduler,
} from "./scheduler/scheduler.js";

export interface RunHandoffOptions<TInput extends PlainObject, TOutput extends PlainObject> {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly workflowInput: PlainObject;
  readonly startNode: ContinuationResult | undefined;
  readonly waitResume: ResumeWaitOptions | undefined;
  readonly branchResumes: Readonly<Record<string, ResumeWaitOptions>>;
  readonly isResume: boolean;
  readonly isRetry: boolean;
  readonly isWaitContinue: boolean;
  readonly isTrackRetry: boolean;
  readonly isWaitContinueTrackResume: boolean;
  readonly runId: string;
  readonly emit: (event: Event) => Promise<void>;
  readonly maxSteps: number;
  readonly previousEvents: readonly Event[];
  readonly workers: number | undefined;
  readonly retryTrack: RunWorkflowTrackRetryOptions | undefined;
  readonly runDir: string;
  readonly projectCwd: string;
  readonly cwd: string;
  readonly trailstepConfig: TrailStepConfig | undefined;
  readonly env: Readonly<Record<string, string | undefined>> | undefined;
  readonly workingAgentProcessRunner: RunContextWorkingAgentProcessRunner | undefined;
  readonly providerWorkingRunner: RunContextProviderWorkingRunner | undefined;
  readonly processRunner: InteractiveProcessRunner | undefined;
  readonly interactiveAttached: boolean | undefined;
  readonly workflowAgents: Readonly<Record<string, WorkflowAgentRole>>;
  readonly workflowTimeout: TimeoutPolicyInput | undefined;
}

/**
 * The scheduler handoff decision: a fresh run, a parallel-track retry, or an
 * answered-track continue takes the root-array scheduler; every other
 * resume/continue/retry runs a single continuation from its replay node.
 */
export async function runWorkflowHandoff<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunHandoffOptions<TInput, TOutput>,
): Promise<RunContinuationResult> {
  const workflowId = options.workflow.id;
  const rootNode = options.startNode ?? options.workflow.start(options.workflowInput as TInput);
  const rootNodes = Array.isArray(rootNode) ? rootNode : [rootNode];
  const shouldUseRootArrayScheduler =
    (!options.isResume && !options.isRetry && !options.isWaitContinue) ||
    options.isTrackRetry ||
    options.isWaitContinueTrackResume;
  const initialExecutedSteps = options.previousEvents.filter(
    (event) => event.type === "step.started",
  ).length;

  if (shouldUseRootArrayScheduler) {
    return await runRootContinuationArrayScheduler({
      nodes: rootNodes,
      ...(Array.isArray(rootNode) ? { rootIsArray: true } : {}),
      runId: options.runId,
      workflowId,
      emit: options.emit,
      maxSteps: options.maxSteps,
      initialSource: `workflow.start for workflow ${workflowId}`,
      workers: options.workers,
      workflowAgents: options.workflowAgents,
      workflowTimeout: options.workflowTimeout,
      runDir: options.runDir,
      projectCwd: options.projectCwd,
      cwd: options.cwd,
      trailstepConfig: options.trailstepConfig,
      env: options.env,
      workingAgentProcessRunner: options.workingAgentProcessRunner,
      providerWorkingRunner: options.providerWorkingRunner,
      processRunner: options.processRunner,
      interactiveAttached: options.interactiveAttached,
      ...(options.isTrackRetry
        ? {
            retry: {
              initialExecutedSteps,
              track: options.retryTrack,
            },
          }
        : options.isWaitContinueTrackResume
          ? {
              retry: {
                initialExecutedSteps,
                track: { mode: "wait-answered" } as const,
              },
              waitResumeBranches: options.branchResumes,
            }
          : {}),
    });
  }

  const resumeWait = options.waitResume;
  const resumedBranchId = resumeWait?.branchId;
  const branchDecorator =
    resumedBranchId === undefined || resumeWait === undefined
      ? undefined
      : createResumedBranchEventDecorator({
          runId: options.runId,
          branchId: resumedBranchId,
          initialStepIndex: resumeWait.stepIndex,
          initialStepId: resumeWait.stepId,
        });
  if (resumedBranchId !== undefined && resumeWait !== undefined) {
    // A legacy branch record can still point at an earlier wait step. Refresh
    // it from the wait this continue is actually consuming before resuming,
    // so branch metadata and the live wait never disagree.
    await persistBranchWait(options.runDir, {
      branchId: resumedBranchId,
      stepId: resumeWait.stepId,
      stepIndex: resumeWait.stepIndex,
      wait: {
        stepId: resumeWait.stepId,
        waitId: resumeWait.wait.waitId,
        kind: resumeWait.wait.kind,
        message: resumeWait.wait.message,
        artifactPaths: resumeWait.wait.artifactPaths,
      },
    });
  }
  const emit =
    branchDecorator === undefined
      ? options.emit
      : async (event: Event) => {
          await options.emit(branchDecorator.decorate(event));
        };

  const result = await runContinuation({
    node: rootNode,
    runId: options.runId,
    workflowId,
    emit,
    maxSteps: options.maxSteps,
    initialSource: options.isRetry
      ? `retry for workflow ${workflowId}`
      : options.isResume
        ? `resume for workflow ${workflowId}`
        : `workflow.start for workflow ${workflowId}`,
    // The original run already used one step-index slot per step.started
    // event ever recorded (successful or failed) -- newly-dispatched steps
    // after resume must continue that sequence, not restart at 1, or their
    // artifact directories collide with the pre-resume steps' directories.
    initialExecutedSteps:
      options.isResume || options.isRetry || options.isWaitContinue
        ? initialExecutedSteps
        : undefined,
    ...(options.waitResume === undefined ? {} : { resumeWait: options.waitResume }),
    workflowAgents: options.workflowAgents,
    workflowTimeout: options.workflowTimeout,
    runDir: options.runDir,
    projectCwd: options.projectCwd,
    cwd: options.cwd,
    trailstepConfig: options.trailstepConfig,
    env: options.env,
    workingAgentProcessRunner: options.workingAgentProcessRunner,
    providerWorkingRunner: options.providerWorkingRunner,
    processRunner: options.processRunner,
    interactiveAttached: options.interactiveAttached,
    ...(resumedBranchId === undefined ? {} : { branchId: resumedBranchId }),
  });

  if (
    resumedBranchId !== undefined &&
    branchDecorator !== undefined &&
    result.status === "waiting"
  ) {
    await persistBranchWait(options.runDir, {
      branchId: resumedBranchId,
      stepId: branchDecorator.latestStepId ?? result.wait.stepId,
      stepIndex: branchDecorator.latestStepIndex,
      wait: result.wait,
    });
  }

  return result;
}
