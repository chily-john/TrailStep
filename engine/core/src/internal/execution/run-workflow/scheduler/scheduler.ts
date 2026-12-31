import { isFailureLikeError } from "../../../../contracts/failures/failures.js";
import { branchSettlementForSummary } from "../../../run-store/run-state/run-state.js";
import type {
  RunContinuationResult,
  WorkflowInvocationContext,
} from "../../continuation/continuation.js";
import {
  explicitDuplicateBranchIdFailure,
  invalidArrayCandidateFailure,
  isRunnableBranchCandidate,
} from "./branch-identity.js";
import { enqueueBranch, runBranch } from "./branch-runner.js";
import { createPersistedTrackRetryPlan } from "./retry-plan.js";
import type {
  BranchState,
  QueuedBranch,
  RunRootContinuationArraySchedulerOptions,
  SchedulerRuntime,
} from "./scheduler.types.js";
import {
  emitBranchStatus,
  isBranchTerminalStatus,
  publicTerminalResult,
  terminalizeTrack,
} from "./track-state.js";
import {
  decrementActiveParallelGroup,
  incrementActiveParallelGroup,
  resolveSchedulerWorkerCount,
  shiftRunnableQueuedBranch,
} from "./worker-pool.js";

export { createResumedBranchEventDecorator } from "./events.js";
export type { RunWorkflowTrackRetryOptions } from "./scheduler.types.js";
export {
  type ContinuationBranchTransition,
  continuationResultBranchTransition,
} from "./track-state.js";
export type { RunRootContinuationArraySchedulerOptions };

export async function runRootContinuationArrayScheduler(
  options: RunRootContinuationArraySchedulerOptions,
): Promise<RunContinuationResult> {
  const resolvedWorkers = resolveSchedulerWorkerCount(options.workers);
  if (!resolvedWorkers.ok) {
    return resolvedWorkers.failure;
  }

  const workers = resolvedWorkers.workers;
  const rootBranchId = "root";
  const branches: BranchState[] = [];
  const queue: QueuedBranch[] = [];
  const runtime: SchedulerRuntime = {
    options,
    branches,
    queue,
    pendingJoins: [],
    activeByParallelGroup: new Map<string, number>(),
    trackAbort: new AbortController(),
    workers,
    rootBranchId,
    splitOccurred: options.rootIsArray === true,
    nextStepIndex: options.retry?.initialExecutedSteps ?? 0,
    terminalResult: undefined,
    terminalBranchId: undefined,
    terminalKind: undefined,
    terminalization: undefined,
    terminalCancellation: undefined,
    acceptedStartedStepIdByBranch: new Map<string, string>(),
    trackedWorkers: new Map<string, Promise<void>>(),
  };

  if (options.retry !== undefined) {
    const workflowContext: WorkflowInvocationContext = {
      workflowId: options.workflowId,
      workflowAgents: options.workflowAgents,
      ...(options.workflowTimeout === undefined
        ? {}
        : { workflowTimeout: options.workflowTimeout }),
      ...(options.workflowRetry === undefined ? {} : { workflowRetry: options.workflowRetry }),
    };
    const retryPlan = await createPersistedTrackRetryPlan({
      nodes: options.nodes,
      rootIsArray: options.rootIsArray === true,
      events: options.previousEvents ?? [],
      runDir: options.runDir,
      workflowId: options.workflowId,
      workflowContext,
      initialSource: options.initialSource,
      track: options.retry.track,
    });
    if (retryPlan.status === "failure") {
      return retryPlan.failure;
    }
    branches.push(...retryPlan.branches);
    queue.push(...retryPlan.queue);
    runtime.pendingJoins.push(...retryPlan.pendingJoins);
    runtime.splitOccurred = retryPlan.splitOccurred;
  } else if (options.rootIsArray === true) {
    if (!options.nodes.every(isRunnableBranchCandidate)) {
      return invalidArrayCandidateFailure(options.initialSource);
    }
    const duplicateBranchIdFailure = explicitDuplicateBranchIdFailure(
      options.nodes,
      options.initialSource,
      branches,
    );
    if (duplicateBranchIdFailure !== undefined) {
      return duplicateBranchIdFailure;
    }
    for (const node of options.nodes) {
      await enqueueBranch(runtime, node, rootBranchId, options.initialSource, true);
    }
  } else {
    const rootNode = options.nodes[0];
    if (rootNode === undefined) {
      return {
        status: "failure",
        failure: {
          code: "invalid_continuation",
          message: `${options.initialSource} returned an invalid continuation node.`,
        },
      };
    }
    await enqueueBranch(
      runtime,
      rootNode,
      undefined,
      options.initialSource,
      false,
      false,
      undefined,
      options.initialWorkflowContext,
    );
  }

  const initialBranchIds = new Set(branches.map((branch) => branch.branchId));

  let activeWorkers = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const schedule = (): void => {
        const finish = (): void => {
          const terminalization = runtime.terminalization;
          if (terminalization === undefined) {
            resolve();
            return;
          }
          void terminalization.promise.then(
            () => resolve(),
            (error: unknown) => reject(error),
          );
        };

        if (runtime.terminalResult !== undefined) {
          finish();
          return;
        }
        if (queue.length === 0) {
          if (activeWorkers === 0) {
            resolve();
          }
          return;
        }

        while (
          runtime.terminalResult === undefined &&
          activeWorkers < workers &&
          queue.length > 0
        ) {
          const queued = shiftRunnableQueuedBranch(queue, runtime.activeByParallelGroup);
          if (queued === undefined) {
            if (activeWorkers === 0) {
              finish();
            }
            return;
          }
          activeWorkers += 1;
          incrementActiveParallelGroup(queued.parallelGroupId, runtime.activeByParallelGroup);
          const ownerBranchId = queued.branch.branchId;
          let settleWorker: () => void = () => undefined;
          const workerSettlement = new Promise<void>((workerResolve) => {
            settleWorker = workerResolve;
          });
          runtime.trackedWorkers.set(ownerBranchId, workerSettlement);

          void (async () => {
            try {
              const branchResult = await runBranch(runtime, queued);
              if (branchResult.status !== "success" && branchResult.status !== "waiting") {
                await terminalizeTrack(runtime, branchResult, undefined, ownerBranchId);
              }
            } catch (error) {
              // A branch that THROWS (a failed branch event append, an unexpected runtime bug)
              // must fail the track, not vanish. The previous shape rejected the outer promise from a
              // non-awaited chain, which was a no-op once the promise had already resolved.
              await reportWorkerFailure(runtime, queued, error, reject);
            } finally {
              runtime.trackedWorkers.delete(ownerBranchId);
              settleWorker();
              activeWorkers -= 1;
              decrementActiveParallelGroup(queued.parallelGroupId, runtime.activeByParallelGroup);
              schedule();
            }
          })();
        }
      };

      schedule();
    });
  } catch (error) {
    // `reportWorkerFailure` records a terminal track result before it rejects, so the
    // rejection is a signal rather than the outcome. When a terminal result exists, keep going:
    // throwing from here would skip terminal branch persistence and replace the structured
    // failure (e.g. `max_steps_exceeded`) with a generic workflow error.
    if (runtime.terminalResult === undefined) {
      throw error;
    }
  }

  if (runtime.terminalResult !== undefined) {
    if (runtime.terminalization !== undefined) {
      await runtime.terminalization.promise;
    }
    return publicTerminalResult(runtime.terminalResult);
  }

  const unrunBranches = branches.filter(
    (branch) => branch.status === "queued" || branch.status === "running",
  );
  if (unrunBranches.length > 0) {
    const branchIds = unrunBranches.map((branch) => branch.branchId);
    const failure = {
      code: "invalid_schedule",
      message: `Schedule drained with branches that never ran: ${branchIds.join(", ")}.`,
      details: { branchIds },
    };
    await Promise.all(branches.map((branch) => emitBranchStatus(runtime, branch)));
    return { status: "failure", failure };
  }

  const waitingBranches = branches.filter((branch) => branch.status === "waiting");
  if (waitingBranches.length > 0) {
    const waitingBranch = waitingBranches.find((branch) => branch.wait !== undefined);
    if (waitingBranch?.wait !== undefined) {
      await Promise.all(branches.map((branch) => emitBranchStatus(runtime, branch)));
      return { status: "waiting", wait: waitingBranch.wait };
    }
    const branchIds = waitingBranches.map((branch) => branch.branchId);
    const failure = {
      code: "invalid_schedule",
      message: `Waiting branches have no recorded wait: ${branchIds.join(", ")}.`,
      details: { branchIds },
    };
    await Promise.all(branches.map((branch) => emitBranchStatus(runtime, branch)));
    return { status: "failure", failure };
  }

  await Promise.all(branches.map((branch) => emitBranchStatus(runtime, branch)));

  const terminalBranches = branches.filter((branch) => isBranchTerminalStatus(branch.status));
  const newlyCreatedJoinBranch = [...terminalBranches]
    .reverse()
    .find(
      (branch) =>
        branch.joinContinuation === true &&
        branch.status === "done" &&
        !initialBranchIds.has(branch.branchId),
    );
  const resumedBranchOutput =
    runtime.options.resumeWaitBranchOutput === true && newlyCreatedJoinBranch === undefined
      ? [...terminalBranches]
          .reverse()
          .find(
            (branch) =>
              branch.status === "done" &&
              runtime.options.waitResumeBranches?.[branch.branchId] !== undefined,
          )
      : undefined;
  if (resumedBranchOutput !== undefined) {
    return {
      status: "success",
      output: resumedBranchOutput.output ?? {},
      ...(resumedBranchOutput.message === undefined
        ? {}
        : { message: resumedBranchOutput.message }),
    };
  }

  const joinContinuationBranch = [...terminalBranches]
    .reverse()
    .find((branch) => branch.joinContinuation === true && branch.status === "done");
  if (joinContinuationBranch !== undefined) {
    return {
      status: "success",
      output: joinContinuationBranch.output ?? {},
      ...(joinContinuationBranch.message === undefined
        ? {}
        : { message: joinContinuationBranch.message }),
    };
  }

  if (
    !runtime.splitOccurred &&
    terminalBranches.length === 1 &&
    terminalBranches[0]?.status === "done"
  ) {
    return {
      status: "success",
      output: terminalBranches[0].output ?? {},
      ...(terminalBranches[0].message === undefined
        ? {}
        : { message: terminalBranches[0].message }),
    };
  }

  return {
    status: "success",
    output: {
      status: "completed",
      branches: Object.fromEntries(
        terminalBranches.map((branch) => [branch.branchId, branchSettlementForSummary(branch)]),
      ),
    },
  };
}

/**
 * Turns a thrown branch into a terminal track failure and unblocks the scheduler.
 *
 * `reject` only has an effect while the outer promise is pending; when a sibling branch already
 * resolved it, the failure would otherwise be dropped. Recording it on the runtime first makes
 * the outcome observable either way.
 */
async function reportWorkerFailure(
  runtime: SchedulerRuntime,
  queued: QueuedBranch,
  error: unknown,
  reject: (error: unknown) => void,
): Promise<void> {
  const failure: RunContinuationResult & { readonly status: "failure" } = {
    status: "failure",
    // An error that already carries a structured failure (the scheduler's own `max_steps_exceeded`
    // guard, for instance) keeps its code. Collapsing it into `branch_failed` would throw away the
    // detail an operator needs to act on.
    failure: isFailureLikeError(error)
      ? error.failure
      : {
          code: "branch_failed",
          message: `Branch ${queued.branch.branchId} (${queued.source}) threw: ${
            error instanceof Error ? error.message : String(error)
          }`,
          details: { branchId: queued.branch.branchId, source: queued.source },
        },
  };

  queued.branch.status = "failed";
  queued.branch.failure = failure.failure;
  queued.branch.updatedAt = new Date().toISOString();

  try {
    await terminalizeTrack(
      runtime,
      failure,
      {
        branchId: queued.branch.branchId,
        kind: "failure",
      },
      queued.branch.branchId,
    );
  } catch {
    // terminalizeTrack persists branch state; if that also fails there is nothing left to do,
    // and the rejection below still surfaces the original error.
  }

  reject(error);
}
