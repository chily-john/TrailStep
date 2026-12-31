import { mkdir } from "node:fs/promises";
import type { Failure } from "../../../../contracts/failures/failures.js";
import {
  isFailureLikeError,
  TrailStepFailureError,
} from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../authoring/workflow/workflow.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../run-store/events/events.js";
import {
  runContextStorage,
  runInBranchStateScope,
} from "../../../run-store/run-context/run-context.js";
import {
  allocateBranchId,
  branchKeyOf,
  branchSettlementForJoin,
} from "../../../run-store/run-state/run-state.js";
import {
  forwardRuntimeOptions,
  type RunContinuationResult,
  runContinuation,
  type WorkflowInvocationContext,
} from "../../continuation/continuation.js";
import {
  explicitDuplicateBranchIdFailure,
  invalidArrayCandidateFailure,
  isRunnableBranchCandidate,
  workflowIdForBranchNode,
} from "./branch-identity.js";
import { admitBranchEvent, decorateBranchEvent } from "./events.js";
import type {
  BranchState,
  QueuedBranch,
  SchedulerBranchScheduling,
  SchedulerRuntime,
} from "./scheduler.types.js";
import {
  applyContinuationBranchTransition,
  continuationResultBranchTransition,
  createBranchRecord,
  emitBranchStatus,
  isBranchTerminalStatus,
  terminalizeTrack,
} from "./track-state.js";
import { normalizeParallelOptions } from "./worker-pool.js";

function allocateStepIndex(runtime: SchedulerRuntime, branch: BranchState): number {
  if (runtime.nextStepIndex >= runtime.options.maxSteps) {
    throw new TrailStepFailureError({
      code: "max_steps_exceeded",
      message: `Workflow exceeded the maxSteps guard (${runtime.options.maxSteps}) at branch ${branch.branchId}.`,
      details: {
        maxSteps: runtime.options.maxSteps,
        branchId: branch.branchId,
        lastStepId: branch.latestStepId,
      },
    });
  }
  runtime.nextStepIndex += 1;
  branch.latestStepIndex = runtime.nextStepIndex;
  branch.updatedAt = new Date().toISOString();
  return runtime.nextStepIndex;
}

export async function enqueueBranch(
  runtime: SchedulerRuntime,
  node: ContinuationResult,
  parentBranchId: string | undefined,
  source: string,
  requireRunnableBranchCandidate: boolean,
  joinContinuation = false,
  scheduling?: SchedulerBranchScheduling,
  workflowContext?: WorkflowInvocationContext,
): Promise<BranchState | undefined> {
  if (trackTerminalized(runtime)) {
    return undefined;
  }
  const isRoot = parentBranchId === undefined && runtime.branches.length === 0;
  const parent =
    parentBranchId === undefined
      ? undefined
      : runtime.branches.find((branch) => branch.branchId === parentBranchId);
  const parentPath = parent?.planPath ?? [0];
  const siblingIndex =
    parentBranchId === undefined
      ? 0
      : runtime.branches.filter((branch) => branch.parentBranchId === parentBranchId).length;
  const planPath = isRoot ? [0] : [...parentPath, siblingIndex];
  const branch = createBranchRecord({
    node,
    parentBranchId,
    source,
    workflowId: workflowIdForBranchNode(
      node,
      workflowContext?.workflowId ?? runtime.options.workflowId,
    ),
    branchId: isRoot
      ? runtime.rootBranchId
      : allocateBranchId(
          node,
          runtime.branches.map((candidate) => candidate.branchId),
        ),
    joinContinuation,
  });
  if (workflowContext !== undefined) {
    branch.workflowContext = workflowContext;
  }
  branch.planPath = planPath;
  branch.branchKey = branchKeyOf(node, planPath);
  const failurePolicy = scheduling?.failurePolicy ?? "fail-fast";
  const parallelGroupId = scheduling?.parallelGroupId;
  const parallelConcurrency = scheduling?.parallelConcurrency;
  branch.failurePolicy = failurePolicy;
  branch.parallelGroupId = parallelGroupId;
  branch.parallelConcurrency = parallelConcurrency;
  const createdEvent = createEvent({
    runId: runtime.options.runId,
    workflowId: runtime.options.workflowId,
    type: "branch.created",
    payload: {
      branchId: branch.branchId,
      branchKey: branch.branchKey,
      ...(branch.parentBranchId === undefined ? {} : { parentBranchId: branch.parentBranchId }),
      ...(branch.requestedBranchId === undefined
        ? {}
        : { requestedBranchId: branch.requestedBranchId }),
      ...(branch.joinContinuation === true ? { joinContinuation: true } : {}),
      ...(branch.pendingPostJoin === true ? { pendingPostJoin: true } : {}),
      workflowId: branch.workflowId,
      source: branch.source,
      ...(branch.splitSource === undefined ? {} : { splitSource: branch.splitSource }),
      ...(parallelGroupId === undefined ? {} : { parallelGroupId }),
      ...(parallelConcurrency === undefined ? {} : { concurrency: parallelConcurrency }),
      failurePolicy,
    },
  });
  branch.createdAt = createdEvent.timestamp;
  branch.updatedAt = createdEvent.timestamp;
  runtime.branches.push(branch);
  runtime.queue.push({
    node,
    branch,
    source,
    requireRunnableBranchCandidate,
    failurePolicy,
    ...(parallelGroupId === undefined ? {} : { parallelGroupId }),
    ...(parallelConcurrency === undefined ? {} : { parallelConcurrency }),
  });
  if (admitBranchEvent(runtime, branch, createdEvent)) {
    const writeBranchEvent = runtime.options.emitBranchEvent ?? runtime.options.emit;
    await writeBranchEvent(createdEvent);
  }
  return branch;
}

function trackTerminalized(runtime: SchedulerRuntime): boolean {
  return runtime.terminalResult !== undefined;
}

function terminalResultIsWaiting(runtime: SchedulerRuntime): boolean {
  return runtime.terminalResult?.status === "waiting";
}

function cancelledBranchResult(
  runtime: SchedulerRuntime,
  branch: BranchState,
): RunContinuationResult {
  return {
    status: "cancelled",
    cancellation: runtime.terminalCancellation ?? { requestedAt: branch.updatedAt },
  };
}

async function runWithBranchState<T>(
  runtime: SchedulerRuntime,
  branchId: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (
    runContextStorage.getStore() === undefined ||
    (!runtime.splitOccurred && branchId === runtime.rootBranchId)
  ) {
    return await fn();
  }
  return await runInBranchStateScope(runtime.options.runDir, branchId, fn);
}

export async function runBranch(
  runtime: SchedulerRuntime,
  queued: QueuedBranch,
): Promise<RunContinuationResult> {
  const { node, branch, source, requireRunnableBranchCandidate, failurePolicy } = queued;
  const options = runtime.options;
  if (trackTerminalized(runtime)) {
    branch.status = "cancelled";
    branch.updatedAt = new Date().toISOString();
    await emitBranchStatus(runtime, branch);
    return cancelledBranchResult(runtime, branch);
  }
  if (requireRunnableBranchCandidate && !isRunnableBranchCandidate(node)) {
    branch.status = "failed";
    branch.updatedAt = new Date().toISOString();
    await emitBranchStatus(runtime, branch);
    return invalidArrayCandidateFailure(source);
  }

  branch.status = "running";
  delete branch.wait;
  branch.updatedAt = new Date().toISOString();
  await emitBranchStatus(runtime, branch);

  const resumeWait = options.waitResumeBranches?.[branch.branchId];
  const resumeNode = resumeWait?.startNode ?? node;
  // A workflow-invocation branch resumed from an inner waiting step must keep
  // its invoked workflow frame (id, agents, output schema and validation) even
  // though the continuation starts at the resolved inner step instead of the
  // invocation's declarative start.
  const executionNode =
    resumeWait !== undefined && resumeWait.startNode !== undefined && isWorkflowInvocationNode(node)
      ? { ...node, workflow: { ...node.workflow, start: () => resumeNode } }
      : resumeNode;
  if (resumeWait !== undefined) {
    runtime.acceptedStartedStepIdByBranch.set(branch.branchId, resumeWait.stepId);
  }

  const branchWorkflowContext = resumeWait?.workflowContext ?? branch.workflowContext;
  const branchInvocationFrames =
    resumeWait?.invocationFrames ??
    (branch.branchId === runtime.rootBranchId ? options.initialInvocationFrames : undefined);
  const branchResult = await runWithBranchState(runtime, branch.branchId, async () =>
    runContinuation({
      ...forwardRuntimeOptions(options),
      node: executionNode,
      workflowId: branchWorkflowContext?.workflowId ?? options.workflowId,
      ...(branchWorkflowContext === undefined
        ? {}
        : { initialWorkflowContext: branchWorkflowContext }),
      ...(branchInvocationFrames === undefined
        ? {}
        : { initialInvocationFrames: branchInvocationFrames }),
      executionSignal: runtime.trackAbort.signal,
      emit: async (event) => {
        if (!admitBranchEvent(runtime, branch, event)) {
          return;
        }
        if (event.type === "step.started" && event.stepId !== undefined) {
          branch.latestStepId = event.stepId;
          runtime.acceptedStartedStepIdByBranch.set(branch.branchId, event.stepId);
        }
        if (runtime.splitOccurred && event.type === "step.started" && event.stepId !== undefined) {
          const stepArtifacts = resolveStepArtifactPaths({
            runDir: options.runDir,
            stepId: event.stepId,
            stepIndex: branch.latestStepIndex,
          });
          await mkdir(stepArtifacts.stepDir, { recursive: true });
        }
        await options.emit(
          decorateBranchEvent(event, options.runId, branch, runtime.splitOccurred),
        );
        if (
          event.type === "step.completed" ||
          event.type === "step.failed" ||
          event.type === "step.cancelled"
        ) {
          runtime.acceptedStartedStepIdByBranch.delete(branch.branchId);
        }
      },
      initialSource:
        !runtime.splitOccurred && branch.branchId === runtime.rootBranchId
          ? source
          : `${source} branch ${branch.branchId}`,
      allocateStepIndex: () => allocateStepIndex(runtime, branch),
      branchId: branch.branchId,
      returnContinuationArrays: true,
      ...(resumeWait === undefined ? {} : { resumeWait }),
    }),
  );

  branch.updatedAt = new Date().toISOString();
  const trackAlreadyTerminal = trackTerminalized(runtime) && !terminalResultIsWaiting(runtime);
  if (trackAlreadyTerminal) {
    if (!isBranchTerminalStatus(branch.status)) {
      branch.status = "cancelled";
      branch.updatedAt = new Date().toISOString();
    }
    await emitBranchStatus(runtime, branch);
    return cancelledBranchResult(runtime, branch);
  }

  if (branchResult.status === "split") {
    if (!branchResult.nodes.every(isRunnableBranchCandidate)) {
      branch.status = "failed";
      branch.failure = invalidArrayCandidateFailure(branchResult.source).failure;
      await emitBranchStatus(runtime, branch);
      return invalidArrayCandidateFailure(branchResult.source);
    }
    const duplicateBranchIdFailure = explicitDuplicateBranchIdFailure(
      branchResult.nodes,
      branchResult.source,
      runtime.branches,
    );
    if (duplicateBranchIdFailure !== undefined) {
      branch.status = "failed";
      branch.failure = duplicateBranchIdFailure.failure;
      await emitBranchStatus(runtime, branch);
      return duplicateBranchIdFailure;
    }
    const normalizedParallelOptions = normalizeParallelOptions(branchResult.parallelOptions);
    if (!normalizedParallelOptions.ok) {
      branch.status = "failed";
      branch.failure = normalizedParallelOptions.failure.failure;
      branch.message = normalizedParallelOptions.failure.failure?.message;
      branch.updatedAt = new Date().toISOString();
      await emitBranchStatus(runtime, branch);
      return normalizedParallelOptions.failure;
    }
    const parallelOptions = normalizedParallelOptions.options;
    if (trackTerminalized(runtime)) {
      branch.status = "cancelled";
      branch.updatedAt = new Date().toISOString();
      await emitBranchStatus(runtime, branch);
      return cancelledBranchResult(runtime, branch);
    }
    runtime.splitOccurred = true;
    branch.status = "split";
    branch.splitSource = branchResult.source;
    if (branch.latestStepId !== undefined && branch.latestStepIndex > 0) {
      const stepArtifacts = resolveStepArtifactPaths({
        runDir: options.runDir,
        stepId: branch.latestStepId,
        stepIndex: branch.latestStepIndex,
      });
      await mkdir(stepArtifacts.stepDir, { recursive: true });
    }
    const childBranches: BranchState[] = [];
    let terminalizedDuringSplit = false;
    const childWorkflowContext = branchResult.workflowContext ?? branchWorkflowContext;
    for (const childNode of branchResult.nodes) {
      if (trackTerminalized(runtime)) {
        terminalizedDuringSplit = true;
        break;
      }
      const child = await enqueueBranch(
        runtime,
        childNode,
        branch.branchId,
        branchResult.source,
        true,
        false,
        {
          parallelGroupId: branch.branchId,
          ...(parallelOptions.concurrency === undefined
            ? {}
            : { parallelConcurrency: parallelOptions.concurrency }),
          failurePolicy: parallelOptions.failurePolicy,
        },
        childWorkflowContext,
      );
      if (child === undefined) {
        terminalizedDuringSplit = true;
        break;
      }
      childBranches.push(child);
    }
    if (terminalizedDuringSplit || trackTerminalized(runtime)) {
      branch.status = "cancelled";
      branch.updatedAt = new Date().toISOString();
      await emitBranchStatus(runtime, branch);
      return cancelledBranchResult(runtime, branch);
    }
    if (branchResult.postContinuation !== undefined) {
      branch.pendingPostJoin = true;
      runtime.pendingJoins.push({
        parentBranchId: branch.branchId,
        childBranchIds: childBranches.map((childBranch) => childBranch.branchId),
        source: branchResult.source,
        failurePolicy: parallelOptions.failurePolicy,
        postContinuation: branchResult.postContinuation,
        ...(branchResult.afterPostContinuation === undefined
          ? {}
          : { afterPostContinuation: branchResult.afterPostContinuation }),
        ...(branchResult.afterPostContinuations === undefined
          ? {}
          : { afterPostContinuations: branchResult.afterPostContinuations }),
        ...(branchResult.postStageContexts === undefined
          ? {}
          : { postStageContexts: branchResult.postStageContexts }),
        completed: {},
      });
    }
    await Promise.all(
      runtime.branches.map((persistedBranch) => emitBranchStatus(runtime, persistedBranch)),
    );
    await emitBranchStatus(runtime, branch);
    return { status: "success", output: {} };
  }

  const transition = continuationResultBranchTransition(branchResult);
  if (transition === undefined) {
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }
  applyContinuationBranchTransition(branch, transition);

  if (branchResult.status === "absoluteSuccess") {
    await terminalizeTrack(
      runtime,
      branchResult,
      { branchId: branch.branchId, kind: "absoluteDone" },
      branch.branchId,
    );
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }

  if (branchResult.status === "absoluteFailure") {
    await terminalizeTrack(
      runtime,
      branchResult,
      { branchId: branch.branchId, kind: "absoluteFail" },
      branch.branchId,
    );
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }

  if (branchResult.status === "failure") {
    if (failurePolicy === "all-settled") {
      await enqueueSatisfiedJoins(runtime, branch);
      await emitBranchStatus(runtime, branch);
      return { status: "success", output: {} };
    }
    await terminalizeTrack(
      runtime,
      branchResult,
      { branchId: branch.branchId, kind: "failure" },
      branch.branchId,
    );
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }

  if (branchResult.status === "waiting") {
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }

  if (branchResult.status === "cancelled") {
    await terminalizeTrack(
      runtime,
      branchResult,
      { branchId: branch.branchId, kind: "cancelled" },
      branch.branchId,
    );
    await emitBranchStatus(runtime, branch);
    return branchResult;
  }

  await enqueueSatisfiedJoins(runtime, branch);
  await emitBranchStatus(runtime, branch);
  return branchResult;
}

type ContinuationResultPostHandler = (
  output: PlainObject,
) => ContinuationResult | Promise<ContinuationResult>;

function postJoinFailure(error: unknown, source: string): Failure {
  if (isFailureLikeError(error)) {
    return error.failure;
  }
  return {
    code: "step_execution_failed",
    message: `parallel post failed for ${source}: ${String(error)}`,
  };
}

async function enqueueSatisfiedJoins(
  runtime: SchedulerRuntime,
  branch: BranchState,
): Promise<void> {
  for (const join of runtime.pendingJoins) {
    if (trackTerminalized(runtime)) {
      return;
    }
    if (!join.childBranchIds.includes(branch.branchId)) {
      continue;
    }
    const settlement = branchSettlementForJoin(branch, join.failurePolicy);
    if (settlement === undefined) {
      continue;
    }
    join.completed = { ...join.completed, [branch.branchId]: settlement };
    if (Object.keys(join.completed).length !== join.childBranchIds.length) {
      continue;
    }

    const postHandlers: readonly ContinuationResultPostHandler[] = [
      join.postContinuation,
      ...(join.afterPostContinuation === undefined ? [] : [join.afterPostContinuation]),
      ...(join.afterPostContinuations ?? []),
    ];
    const postStages = postHandlers.map((run, index) => ({
      run,
      context: join.postStageContexts?.[index],
    }));
    const firstPostStage = postStages[0];
    if (firstPostStage === undefined) {
      continue;
    }
    if (trackTerminalized(runtime)) {
      return;
    }
    let nextNode: ContinuationResult;
    try {
      nextNode = await firstPostStage.run({ status: "completed", branches: join.completed });
    } catch (error) {
      if (trackTerminalized(runtime)) {
        return;
      }
      await terminalizeTrack(
        runtime,
        {
          status: "failure",
          failure: postJoinFailure(error, join.source),
        },
        undefined,
        branch.branchId,
      );
      return;
    }
    if (trackTerminalized(runtime)) {
      return;
    }
    const postBranch = await enqueueBranch(
      runtime,
      nextNode,
      join.parentBranchId,
      `post for ${join.source}`,
      false,
      true,
      undefined,
      firstPostStage.context,
    );
    if (postBranch === undefined) {
      return;
    }
    if (trackTerminalized(runtime)) {
      return;
    }
    const remainingStages = postStages.slice(1);
    const nextStage = remainingStages[0];
    if (nextStage !== undefined) {
      const laterStages = remainingStages.slice(1);
      runtime.pendingJoins.push({
        parentBranchId: join.parentBranchId,
        childBranchIds: [postBranch.branchId],
        source: `post for ${join.source}`,
        failurePolicy: "fail-fast",
        postContinuation: async (aggregateOutput) => {
          const branches = aggregateOutput.branches as Record<string, PlainObject> | undefined;
          const [output] = Object.values(branches ?? {});
          return await nextStage.run(output ?? {});
        },
        ...(laterStages.length === 0
          ? {}
          : { afterPostContinuations: laterStages.map((stage) => stage.run) }),
        postStageContexts: remainingStages.map((stage) => stage.context),
        completed: {},
      });
    }
  }
}
