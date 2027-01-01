import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import type { RunRuntimeOptions } from "../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../json/json.js";
import { runContextStorage } from "../../run-store/run-context/run-context.js";
import { releaseRunLock } from "../../run-store/run-lock/run-lock.js";
import { openRunState, type RunStateWriter } from "../../run-store/run-state/run-state.js";
import { isWorkflowCancellationError } from "../cancellation/cancellation.js";
import { workflowFailure } from "../failures/failures.js";
import { runWorkflowHandoff } from "./handoff.js";
import {
  acquireRunLockForCreatedRun,
  initializeRunSession,
  type RunSession,
} from "./initialization/initialization.js";
import { findAnsweredParallelBranches, prepareRunInvocation } from "./invocation/invocation.js";
import { cancelRun, completeRun, failRun, type RunOutcomeContext } from "./outcome/outcome.js";

export type { RequestCancellationOutcome } from "./outcome/outcome.js";
export { requestCancellation } from "./outcome/outcome.js";

import type { Result, RunWorkflowOptions } from "./run-workflow.types.js";

export type {
  Result,
  RunWorkflowOptions,
  RunWorkflowRetryOptions,
  RunWorkflowTrackRetryOptions,
  WaitResultDetails,
} from "./run-workflow.types.js";

export { findAnsweredParallelBranches };

export async function runWorkflow<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunWorkflowOptions<TInput, TOutput>,
): Promise<Result<TOutput>> {
  const maxSteps = options.maxSteps ?? 1000;

  const initialized = await initializeRunSession(options);
  if (initialized.status === "failure") {
    return {
      status: "failure",
      runId: initialized.runId,
      runDir: initialized.runDir,
      failure: initialized.failure,
      events: initialized.events,
    };
  }

  const session = initialized.session;
  const acquired = await acquireRunLockForCreatedRun({
    runDir: session.runDir,
    runId: session.runId,
    createdRunDir: session.createdRunDir,
    tmpDir: session.tmpDir,
    createdTmpDir: session.createdTmpDir,
  });
  if (acquired.status === "held") {
    const failure = workflowFailure(
      new TrailStepFailureError({
        code: "run_already_active",
        message: `Run ${session.runId} is already being executed by process ${acquired.lock.pid}.`,
        details: {
          runDir: session.runDir,
          holderPid: acquired.lock.pid,
          holderStartedAt: acquired.lock.startedAt,
          holderLastHeartbeatAt: acquired.lock.lastHeartbeatAt,
        },
      }),
    );
    return await failRun(outcomeContext(session), failure, undefined, { emit: false });
  }

  const lock = acquired.lock;
  let writer: RunStateWriter | undefined;
  try {
    writer = await openRunState({
      runDir: session.runDir,
      runId: session.runId,
      workflowId: options.workflow.id,
      owner: { pid: lock.pid, lockNonce: lock.nonce },
    });
    writer.fold(session.events);
    session.attachWriter(writer);
    await session.publishStagedEvents();
    return await runContextStorage.run(session.runContext, () =>
      runWorkflowBody(session, options, maxSteps),
    );
  } catch (error) {
    if (isWorkflowCancellationError(error)) {
      return (await cancelRun(
        outcomeContext(session),
        error.cancellation,
      )) as unknown as Result<TOutput>;
    }

    return await failRun(outcomeContext(session), workflowFailure(error));
  } finally {
    // Settle the writer queue (idempotent; the fold has no separate materialized
    // artifact) and release on EVERY exit path, including `waiting`: a durable
    // wait ends this process and a later `continue` must reacquire the lock.
    if (writer !== undefined) {
      await writer.settle().catch(() => undefined);
    }
    await releaseRunLock(session.runDir, lock).catch(() => undefined);
  }
}

/**
 * The run body: decide how this invocation starts, hand the root nodes to the
 * scheduler or a single continuation, then map the terminal continuation
 * result to a run outcome. Every branch returns the same `Result` shape the
 * lock-holding wrapper reports.
 */
async function runWorkflowBody<TInput extends PlainObject, TOutput extends PlainObject>(
  session: RunSession,
  options: RunWorkflowOptions<TInput, TOutput>,
  maxSteps: number,
): Promise<Result<TOutput>> {
  const invocation = await prepareRunInvocation({
    workflow: options.workflow,
    input: options.input,
    resume: options.resume,
    retry: options.retry,
    continue: options.continue,
    previousEvents: session.events,
    runId: session.runId,
    runName: session.runName,
    runDir: session.runDir,
    emit: session.emit,
    runContext: session.runContext,
    projectCwd: session.projectCwd,
    cwd: session.cwd,
  });

  if (invocation.status === "failure") {
    return {
      status: "failure",
      runId: session.runId,
      runDir: session.runDir,
      failure: invocation.failure,
      events: session.events,
    };
  }

  if (invocation.status === "cancelled") {
    return (await cancelRun(
      outcomeContext(session),
      invocation.cancellation,
    )) as unknown as Result<TOutput>;
  }

  if (invocation.status === "waiting") {
    return {
      status: "waiting",
      runId: session.runId,
      runDir: session.runDir,
      wait: invocation.wait,
      events: session.events,
    } as unknown as Result<TOutput>;
  }

  const waitResume =
    invocation.waitResume === undefined
      ? undefined
      : {
          stepId: invocation.waitResume.resumedStepId,
          stepIndex: invocation.waitResume.stepIndex,
          phaseIndex: invocation.waitResume.phaseIndex,
          phaseValue: invocation.waitResume.phaseValue,
          waitOutputs: invocation.waitResume.waitOutputs,
          seenWaitIds: invocation.waitResume.seenWaitIds,
          wait: invocation.waitResume.wait,
          ...(invocation.waitResume.branchId === undefined
            ? {}
            : { branchId: invocation.waitResume.branchId }),
        };

  // Map the public RunWorkflowOptions shape to the one internal carrier once;
  // every boundary below receives it by spread and cannot silently drop a field.
  const runtime: RunRuntimeOptions = {
    runId: session.runId,
    emit: session.emit,
    getRunState: () => session.runState(),
    maxSteps,
    workflowAgents: options.workflow.agents ?? {},
    workflowTimeout: options.workflow.timeout,
    workflowRetry: options.workflow.retry,
    runDir: session.runDir,
    tmpDir: session.tmpDir,
    projectCwd: session.projectCwd,
    cwd: session.cwd,
    trailstepConfig: session.trailstepConfig,
    env: options.env,
    workingAgentProcessRunner: options.workingAgentProcessRunner,
    providerWorkingRunner: options.providerWorkingRunner,
    providerStderrMode: options.providerStderrMode ?? "mirror",
    processRunner: options.processRunner,
    interactiveAttached: options.interactiveAttached,
  };

  const continuation = await runWorkflowHandoff({
    ...runtime,
    workflow: options.workflow,
    workflowInput: invocation.workflowInput,
    startNode: invocation.startNode,
    waitResume,
    branchResumes: invocation.branchResumes,
    isResume: invocation.isResume,
    isRetry: invocation.isRetry,
    isWaitContinue: invocation.isWaitContinue,
    isTrackRetry: invocation.isTrackRetry,
    isWaitContinueTrackResume: invocation.isWaitContinueTrackResume,
    resumeWaitBranchOutput: invocation.resumeWaitBranchOutput,
    ...(invocation.retryBranchId === undefined ? {} : { retryBranchId: invocation.retryBranchId }),
    ...(invocation.initialInvocationFrames === undefined
      ? {}
      : { initialInvocationFrames: invocation.initialInvocationFrames }),
    ...(invocation.initialWorkflowContext === undefined
      ? {}
      : { initialWorkflowContext: invocation.initialWorkflowContext }),
    emitBranchEvent: session.emitBranchEvent,
    previousEvents: session.events,
    workers: options.scheduler?.workers,
    retryTrack: options.retry?.track,
  });

  if (continuation.status === "failure" || continuation.status === "absoluteFailure") {
    return await failRun(outcomeContext(session), continuation.failure, continuation.message);
  }

  if (continuation.status === "cancelled") {
    return (await cancelRun(
      outcomeContext(session),
      continuation.cancellation,
    )) as unknown as Result<TOutput>;
  }

  if (continuation.status === "waiting") {
    return {
      status: "waiting",
      runId: session.runId,
      runDir: session.runDir,
      wait: continuation.wait,
      events: session.events,
    } as unknown as Result<TOutput>;
  }

  if (continuation.status === "split") {
    return await failRun(outcomeContext(session), {
      code: "unsupported_continuation",
      message: "A continuation array escaped workflow scheduling.",
    });
  }

  return await completeRun(
    outcomeContext(session),
    options.workflow,
    continuation.output,
    continuation.message,
  );
}

function outcomeContext(session: RunSession): RunOutcomeContext {
  return {
    runId: session.runId,
    runDir: session.runDir,
    workflowId: session.runContext.workflowId ?? "",
    events: session.events,
    emit: session.emit,
    emitBestEffort: session.emitBestEffort,
  };
}
