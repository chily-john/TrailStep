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
import type { RunState } from "../../../contracts/run-state/run-state.types.js";
import type { PlainObject } from "../../../json/json.js";
import { type ContinuationResult, isStepNode } from "../../authoring/step/step.js";
import type { Workflow } from "../../authoring/workflow/workflow.js";
import { createEvent } from "../../run-store/events/events.js";
import {
  type ResumeWaitOptions,
  type RunContinuationResult,
  runContinuation,
} from "../continuation/continuation.js";
import {
  type ContinuationBranchTransition,
  continuationResultBranchTransition,
  createResumedBranchEventDecorator,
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
  readonly emitBranchEvent?: (event: Event) => Promise<void>;
  readonly getRunState?: () => RunState;
  readonly maxSteps: number;
  readonly previousEvents: readonly Event[];
  readonly workers: number | undefined;
  readonly retryTrack: RunWorkflowTrackRetryOptions | undefined;
  readonly retryBranchId?: string;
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
  const initialExecutedSteps = options.previousEvents.filter(
    (event) => event.type === "step.started",
  ).length;
  const rootNode = options.startNode ?? options.workflow.start(options.workflowInput as TInput);
  const rootNodes = Array.isArray(rootNode) ? rootNode : [rootNode];
  const shouldUseRootArrayScheduler =
    (!options.isResume && !options.isRetry && !options.isWaitContinue) ||
    options.isTrackRetry ||
    options.isWaitContinueTrackResume;
  if (shouldUseRootArrayScheduler) {
    return await runRootContinuationArrayScheduler({
      nodes: rootNodes,
      ...(Array.isArray(rootNode) ? { rootIsArray: true } : {}),
      runId: options.runId,
      workflowId,
      emit: options.emit,
      ...(options.emitBranchEvent === undefined
        ? {}
        : { emitBranchEvent: options.emitBranchEvent }),
      ...(options.getRunState === undefined ? {} : { getRunState: options.getRunState }),
      previousEvents: options.previousEvents,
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
  const resumedWaitBranchId = resumeWait?.branchId;
  const resumedBranchId = resumedWaitBranchId ?? options.retryBranchId;
  const branchDecorator =
    resumedBranchId === undefined
      ? undefined
      : createResumedBranchEventDecorator({
          runId: options.runId,
          branchId: resumedBranchId,
          initialStepIndex: resumeWait === undefined ? initialExecutedSteps : resumeWait.stepIndex,
          initialStepId:
            resumeWait === undefined
              ? (lastStepStarted(options.previousEvents)?.stepId ??
                (options.startNode !== undefined && isStepNode(options.startNode)
                  ? options.startNode.config.id
                  : undefined))
              : resumeWait.stepId,
        });
  if (resumedWaitBranchId !== undefined && resumeWait !== undefined) {
    // Record the wait this continue is actually consuming before resuming, so
    // branch metadata and the live wait never disagree.
    const wait = {
      stepId: resumeWait.stepId,
      waitId: resumeWait.wait.waitId,
      kind: resumeWait.wait.kind,
      message: resumeWait.wait.message,
      artifactPaths: resumeWait.wait.artifactPaths,
    };
    const writeBranchEvent = options.emitBranchEvent ?? options.emit;
    await writeBranchEvent(
      createEvent({
        runId: options.runId,
        workflowId,
        type: "branch.statusChanged",
        payload: {
          branchId: resumedWaitBranchId,
          status: "waiting",
          latestStepIndex: resumeWait.stepIndex,
          latestStepId: resumeWait.stepId,
          wait,
        },
      }),
    );
  }
  const emit =
    branchDecorator === undefined
      ? options.emit
      : async (event: Event) => {
          await options.emit(branchDecorator.decorate(event));
        };
  const emittedEvents: Event[] = [];
  const trackedEmit = async (event: Event): Promise<void> => {
    emittedEvents.push(event);
    await emit(event);
  };

  const result = await runContinuation({
    node: rootNode,
    runId: options.runId,
    workflowId,
    emit: trackedEmit,
    ...(options.getRunState === undefined ? {} : { getRunState: options.getRunState }),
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

  // A single-continuation resume/retry/continue runs the branch itself (the
  // scheduler is not running it), so this path must emit the branch's terminal
  // or re-parked status too; otherwise the fold leaves the branch `waiting`
  // even after the workflow completed.
  const statusBranchId = resumedBranchId ?? "root";
  const newStepStartedCount = emittedEvents.filter((event) => event.type === "step.started").length;
  const latestStepId =
    branchDecorator?.latestStepId ??
    lastStepStarted(emittedEvents)?.stepId ??
    resumeWait?.stepId ??
    lastStepStarted(options.previousEvents)?.stepId;
  const latestStepIndex =
    branchDecorator?.latestStepIndex ??
    (newStepStartedCount > 0
      ? initialExecutedSteps + newStepStartedCount
      : (resumeWait?.stepIndex ?? initialExecutedSteps));
  const statusPayload = resumedBranchStatusPayload({
    branchId: statusBranchId,
    result,
    latestStepIndex,
    ...(latestStepId === undefined ? {} : { latestStepId }),
  });
  if (statusPayload !== undefined) {
    const writeBranchEvent = options.emitBranchEvent ?? options.emit;
    await writeBranchEvent(
      createEvent({
        runId: options.runId,
        workflowId,
        type: "branch.statusChanged",
        payload: statusPayload,
      }),
    );
  }

  return result;
}

function lastStepStarted(events: readonly Event[]): Event | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "step.started") return event;
  }
  return undefined;
}

function resumedBranchStatusPayload(options: {
  readonly branchId: string;
  readonly result: Awaited<ReturnType<typeof runContinuation>>;
  readonly latestStepIndex: number;
  readonly latestStepId?: string;
}): Record<string, unknown> | undefined {
  const transition: ContinuationBranchTransition | undefined = continuationResultBranchTransition(
    options.result,
  );
  if (transition === undefined) {
    return undefined;
  }
  return {
    branchId: options.branchId,
    latestStepIndex: options.latestStepIndex,
    ...(options.latestStepId === undefined ? {} : { latestStepId: options.latestStepId }),
    status: transition.status,
    ...(transition.status === "done"
      ? {
          output: transition.output,
          ...(transition.message === undefined ? {} : { message: transition.message }),
        }
      : {}),
    ...(transition.status === "failed"
      ? {
          failure: transition.failure,
          ...(transition.message === undefined ? {} : { message: transition.message }),
        }
      : {}),
    ...(transition.status === "waiting" ? { wait: transition.wait } : {}),
  };
}
