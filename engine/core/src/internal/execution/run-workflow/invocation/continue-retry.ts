import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { isParallelNode } from "../../../authoring/step/step.js";
import {
  createEvent,
  findLatestPendingWait,
  waitEventBranchId,
} from "../../../run-store/events/events.js";
import { deriveRunState } from "../../../run-store/run-state/run-state.js";
import type { ResumeWaitOptions } from "../../continuation/continuation.js";
import { readWaitArtifactPaths, readWaitId, replayToWaitingStep } from "../../resume/resume.js";
import { replayToRetryFailure } from "../../retry/retry.js";
import {
  findAnsweredParallelBranches,
  findNestedMultipleWaitingBranches,
  findPostJoinPendingWait,
  hasSupportedRootParallelTrackRetryMetadata,
  readWorkflowStartedInput,
} from "./parallel-track.js";
import {
  assertWorkflowInput,
  type RunInvocation,
  type RunInvocationOptions,
  readyInvocation,
  replayWithoutClobberingStateOnFailure,
} from "./preparation.js";
import { replayToCancelledStep } from "./replay-to-cancelled-step.js";

/**
 * A pre-P1b parallel run has a legacy track snapshot but no `branch.created`
 * events, so the split branches and their waits cannot be reconstructed from
 * the trail. This version does not read the legacy snapshot; refuse with an
 * explicit recovery message instead of failing later as a step-id drift.
 */
function legacyParallelRunFailure<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
): { readonly code: string; readonly message: string } | undefined {
  if (options.previousEvents.some((event) => event.type === "branch.created")) {
    return undefined;
  }
  const input = readWorkflowStartedInput(options.previousEvents);
  if (input === undefined) {
    return undefined;
  }
  let startsSplit = false;
  try {
    const root = options.workflow.start(input as TInput);
    startsSplit = Array.isArray(root) || isParallelNode(root);
  } catch {
    return undefined;
  }
  if (!startsSplit) {
    return undefined;
  }
  return {
    code: "legacy_parallel_run_unsupported",
    message: `Run ${options.runId} has no branch trail events (it predates branch.created), so its parallel branches cannot be reconstructed safely. Restart the workflow with a fresh run, or continue it with the TrailStep version that originally wrote its legacy track snapshot.`,
  };
}

export async function prepareContinue<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
  inputSchema: Schema<TInput> | undefined,
): Promise<RunInvocation> {
  const legacyFailure = legacyParallelRunFailure(options);
  if (legacyFailure !== undefined) {
    return { status: "failure", failure: legacyFailure };
  }
  const hasParallelTrack = await hasSupportedRootParallelTrackRetryMetadata(
    options.runDir,
    options.previousEvents,
  );
  if (!hasParallelTrack) {
    const nestedWaitingBranchIds = await findNestedMultipleWaitingBranches(options.previousEvents);
    if (nestedWaitingBranchIds !== undefined) {
      return {
        status: "failure",
        failure: {
          code: "resume_nested_branch_unsupported",
          message: `Multiple nested waiting branches (${nestedWaitingBranchIds.join(
            ", ",
          )}) cannot be resumed together by single-continuation resume; this nested parallel wait continue is unsupported.`,
        },
      };
    }
  }
  // Resolve a post-join wait even when the track metadata is absent: the
  // branch record (not the scheduler track shape) is what marks the wait as
  // replayable through the single-continuation path when no answered branch
  // (or check wait) is resumable yet.
  const postJoinWait = await findPostJoinPendingWait(options.previousEvents);
  const answeredBranches = await findAnsweredParallelBranches(
    options.runDir,
    options.previousEvents,
  );
  const useTrackWaitContinue =
    answeredBranches.length > 0 || (hasParallelTrack && postJoinWait === undefined);
  if (!useTrackWaitContinue) {
    const replay = await replayWithoutClobberingStateOnFailure(options.runDir, () =>
      replayToWaitingStep({
        workflow: options.workflow,
        events: options.previousEvents,
        runDir: options.runDir,
        ...(postJoinWait === undefined
          ? {}
          : { branchId: postJoinWait.branchId, waitEventId: postJoinWait.wait.id }),
      }),
    );
    if (replay.status === "failure") {
      return { status: "failure", failure: replay.failure };
    }
    await options.runContext.state.hydratePersisted();
    await options.runContext.globalState.hydratePersisted();

    const workflowInput = assertWorkflowInput(inputSchema, replay.input);
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflow.id,
        type: "workflow.resumed",
        payload: {
          resumeKind: "wait",
          resumedFromRunDir: options.runDir,
          resumedStepId: replay.resumedStepId,
          sourceWaitEventId: replay.sourceWaitEventId,
        },
      }),
    );

    return readyInvocation({
      workflowInput,
      startNode: replay.node,
      waitResume: replay,
      isWaitContinue: true,
      initialInvocationFrames: replay.invocationFrames,
      initialWorkflowContext: replay.workflowContext,
    });
  }

  let branchesToResume = answeredBranches;
  if (answeredBranches.length === 0) {
    const pendingWait = findLatestPendingWait(options.previousEvents);
    if (pendingWait === undefined) {
      return {
        status: "failure",
        failure: {
          code: "continue_target_not_waiting",
          message: "Continue target has no pending wait.",
        },
      };
    }

    // A check wait is self-evaluating: a continue re-runs the pending check
    // on its branch instead of parking on a human answer artifact that a
    // check wait never writes. Human (input) waits park answer-less.
    if (pendingWait.payload.kind !== "check") {
      // The track is still waiting but no branch has an answer yet. Park the
      // run back on its pending wait instead of failing with a misleading
      // continue error; the answered-branch resume below is what consumes an
      // answer, and an answer-less pending wait keeps the run waiting.
      return {
        status: "waiting",
        wait: {
          stepId: pendingWait.stepId ?? "",
          waitId: readWaitId(pendingWait) ?? "",
          kind: "input",
          message:
            typeof pendingWait.payload.message === "string" ? pendingWait.payload.message : "",
          artifactPaths: readWaitArtifactPaths(pendingWait) ?? {
            requestFile: "",
            answerFile: "",
          },
        },
      };
    }
    branchesToResume = [waitEventBranchId(pendingWait)];
  }

  const persistedInput = readWorkflowStartedInput(options.previousEvents);
  if (persistedInput === undefined) {
    return {
      status: "failure",
      failure: {
        code: "continue_target_not_found",
        message: "Continue target workflow started payload missing input.",
      },
    };
  }
  await options.runContext.state.hydratePersisted();
  await options.runContext.globalState.hydratePersisted();
  const workflowInput = assertWorkflowInput(inputSchema, persistedInput);
  const startNode = options.workflow.start(workflowInput);

  const branchResumes: Record<string, ResumeWaitOptions> = {};
  const answeredBranchReplays = new Map<string, Awaited<ReturnType<typeof replayToWaitingStep>>>();
  const derivedState = deriveRunState(options.previousEvents);
  for (const branchId of branchesToResume) {
    // An unsplit run has no per-branch state file for its implicit root branch;
    // scope only real split branches (root keeps the run-level state scope).
    const scopeBranchId =
      branchId === derivedState.rootBranchId && !derivedState.splitOccurred ? undefined : branchId;
    const waitEventId = postJoinWait?.branchId === branchId ? postJoinWait.wait.id : undefined;
    const replay = await replayWithoutClobberingStateOnFailure(options.runDir, () =>
      replayToWaitingStep({
        workflow: options.workflow,
        events: options.previousEvents,
        runDir: options.runDir,
        ...(scopeBranchId === undefined ? {} : { branchId: scopeBranchId }),
        ...(waitEventId === undefined ? {} : { waitEventId }),
      }),
    );
    answeredBranchReplays.set(branchId, replay);
    if (replay.status === "failure") {
      // A branch-scoped replay failure must surface as a resume validation
      // failure instead of being silently skipped for the answered branch.
      // Mirrors the single-wait (non-parallel) resume failure path below.
      return { status: "failure", failure: replay.failure };
    }
    branchResumes[branchId] = {
      stepId: replay.resumedStepId,
      stepIndex: replay.stepIndex,
      phaseIndex: replay.phaseIndex,
      phaseValue: replay.phaseValue,
      waitOutputs: replay.waitOutputs,
      seenWaitIds: replay.seenWaitIds,
      wait: replay.wait,
      // Resume from the resolved waiting-step node so branches whose wait
      // is not their first step resume from the step they actually reached.
      startNode: replay.node,
      ...(scopeBranchId === undefined
        ? {
            workflowContext: replay.workflowContext,
            invocationFrames: replay.invocationFrames,
          }
        : {
            workflowContext: replay.branchWorkflowContext ?? replay.workflowContext,
          }),
    };
  }

  // Reuse the first answered branch's replay already computed above instead of
  // replaying the same branch a second time just to emit workflow.resumed.
  await options.runContext.state.hydratePersisted();
  await options.runContext.globalState.hydratePersisted();
  const firstAnsweredBranchId = branchesToResume[0];
  const firstReplay =
    firstAnsweredBranchId === undefined
      ? undefined
      : answeredBranchReplays.get(firstAnsweredBranchId);
  if (firstReplay?.status === "success") {
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflow.id,
        type: "workflow.resumed",
        payload: {
          resumeKind: "wait",
          resumedFromRunDir: options.runDir,
          resumedStepId: firstReplay.resumedStepId,
          sourceWaitEventId: firstReplay.sourceWaitEventId,
        },
      }),
    );
  }

  return readyInvocation({
    workflowInput,
    startNode,
    branchResumes,
    isWaitContinue: true,
    isWaitContinueTrackResume: true,
    // Non-flat nested continue previously resumed a single branch and returned
    // that branch's output; keep that output selection when no `.post` join
    // continuation branch exists.
    resumeWaitBranchOutput: !hasParallelTrack,
  });
}

export async function prepareRetry<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInvocationOptions<TInput, TOutput>,
  inputSchema: Schema<TInput> | undefined,
  isCancelledCycleRetry: boolean,
  cancelledRetryTarget: number | undefined,
): Promise<RunInvocation> {
  const retry = options.retry;
  if (retry === undefined) {
    return {
      status: "failure",
      failure: { code: "retry_target_not_found", message: "Retry target is missing." },
    };
  }

  const legacyFailure = legacyParallelRunFailure(options);
  if (legacyFailure !== undefined) {
    return { status: "failure", failure: legacyFailure };
  }
  if (await hasSupportedRootParallelTrackRetryMetadata(options.runDir, options.previousEvents)) {
    const persistedInput = readWorkflowStartedInput(options.previousEvents);
    if (persistedInput === undefined) {
      return {
        status: "failure",
        failure: {
          code: "retry_target_not_found",
          message: "workflow.started payload is missing input.",
        },
      };
    }
    await options.runContext.state.hydratePersisted();
    await options.runContext.globalState.hydratePersisted();
    const workflowInput = assertWorkflowInput(inputSchema, persistedInput);
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflow.id,
        type: "workflow.retryStarted",
        payload: {
          retryKind: retry.kind,
          retryPlanner: "track",
          retriedFromRunDir: options.runDir,
        },
      }),
    );

    return readyInvocation({
      workflowInput,
      isRetry: true,
      isTrackRetry: true,
    });
  }

  if (isCancelledCycleRetry) {
    // A cancelled run has no unresolved failure to retry, so the retry
    // target is the step the cancellation interrupted: the run re-executes
    // that step instead of staying bricked.
    const replay = await replayWithoutClobberingStateOnFailure(options.runDir, () =>
      replayToCancelledStep({
        workflow: options.workflow,
        events: options.previousEvents,
        runDir: options.runDir,
        cancelledEventIndex: cancelledRetryTarget ?? -1,
      }),
    );
    if (replay.status === "failure") {
      return { status: "failure", failure: replay.failure };
    }
    await options.runContext.state.hydratePersisted();
    await options.runContext.globalState.hydratePersisted();

    const workflowInput = assertWorkflowInput(inputSchema, replay.input);
    await options.emit(
      createEvent({
        runId: options.runId,
        workflowId: options.workflow.id,
        type: "workflow.retryStarted",
        payload: {
          retryKind: retry.kind,
          retriedFromRunDir: options.runDir,
          retriedStepId: replay.retriedStepId,
          sourceCancellationEventId: replay.sourceCancellationEventId,
        },
      }),
    );

    return readyInvocation({
      workflowInput,
      startNode: replay.node,
      isRetry: true,
      ...(replay.branchId === undefined ? {} : { retryBranchId: replay.branchId }),
      initialInvocationFrames: replay.invocationFrames,
      initialWorkflowContext: replay.workflowContext,
    });
  }

  const replay = await replayWithoutClobberingStateOnFailure(options.runDir, () =>
    replayToRetryFailure({
      workflow: options.workflow,
      events: options.previousEvents,
      runDir: options.runDir,
    }),
  );
  if (replay.status === "failure") {
    return { status: "failure", failure: replay.failure };
  }
  await options.runContext.state.hydratePersisted();
  await options.runContext.globalState.hydratePersisted();

  const workflowInput = assertWorkflowInput(inputSchema, replay.input);
  await options.emit(
    createEvent({
      runId: options.runId,
      workflowId: options.workflow.id,
      type: "workflow.retryStarted",
      payload: {
        retryKind: retry.kind,
        retriedFromRunDir: options.runDir,
        retriedStepId: replay.retriedStepId,
        sourceFailureEventId: replay.sourceFailureEventId,
        sourceFailureReplayPosition: replay.sourceFailureReplayPosition,
      },
    }),
  );

  return readyInvocation({
    workflowInput,
    startNode: replay.node,
    isRetry: true,
    ...(replay.branchId === undefined ? {} : { retryBranchId: replay.branchId }),
    initialInvocationFrames: replay.invocationFrames,
    initialWorkflowContext: replay.workflowContext,
  });
}
