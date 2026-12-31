import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import { errorMessage } from "../../../../json/json.js";
import type { StepNode } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { readBranchRunState, readWaitRequest } from "../../../run-store/artifacts/artifacts.js";
import {
  listPendingWaits,
  readEventBranchId,
  readPlainPayload,
} from "../../../run-store/events/events.js";
import { withStepContext } from "../../../run-store/run-context/run-context.js";
import { deriveRunState } from "../../../run-store/run-state/run-state.js";
import {
  rootInvocationContextForWorkflow,
  type WorkflowInvocationContext,
  type WorkflowInvocationFrame,
} from "../../continuation/continuation.js";
import {
  branchScopedReplayEvents,
  recordedBranchIdentityForAttempt,
  recordedBranchKeyForBranchId,
  replayCompletedSteps,
  resolveBranchNodeFromHistory,
} from "../replay-completed-steps/replay-completed-steps.js";
import {
  findLatestPendingWait,
  findStepStartedIndex,
  readStepIndex,
  readWaitArtifactPaths,
  readWaitId,
  resumeFailure,
  stepDirForIndex,
  stepStartedOrdinalBefore,
} from "./replay-wait-events.js";
import { replayWaitingStepPrefix } from "./replay-waiting-step-prefix.js";
import { branchEntryState, resolveBranchNode } from "./resolve-branch-node.js";

export interface ReplayToWaitingStepResult {
  readonly status: "success";
  readonly input: PlainObject;
  readonly node: StepNode;
  readonly resumedStepId: string;
  readonly sourceWaitEventId: string;
  readonly stepIndex: number;
  readonly phaseIndex: number;
  readonly phaseValue: PlainObject;
  readonly waitOutputs: Readonly<Record<string, PlainObject>>;
  readonly seenWaitIds: readonly string[];
  readonly branchId?: string;
  /** Reconstructed invocation frames reaching the waiting step. */
  readonly invocationFrames: readonly WorkflowInvocationFrame[];
  /** Current workflow context at the waiting step. */
  readonly workflowContext: WorkflowInvocationContext;
  /**
   * Branch container workflow context for a branch-scoped wait, used by a
   * live branch child whose `done` must not pop the enclosing stage frame.
   */
  readonly branchWorkflowContext?: WorkflowInvocationContext;
  readonly wait: {
    readonly stepId: string;
    readonly waitId: string;
    readonly kind: "input" | "check";
    readonly message: string;
    readonly phaseIndex: number;
    readonly retryAfterSeconds?: number;
    readonly artifactPaths: { readonly requestFile: string; readonly answerFile: string };
    readonly outputSchema: Record<string, unknown>;
  };
}

export { readWaitArtifactPaths, readWaitId } from "./replay-wait-events.js";

export async function replayToWaitingStep<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly runDir: string;
  /**
   * Optional parallel-track scope: branch id to resume within. When given,
   * the pending wait must belong to this branch and the branch's persisted
   * run state is read from `runDir/branches/<branchId>.state.json`.
   */
  readonly branchId?: string;
  /**
   * Optional explicit pending wait event id. Used for a recorded/legacy wait
   * that predates branch identity on wait events: the branch is known from
   * the branch record, while the wait event still carries no `branchId`.
   * The event must still be unresolved.
   */
  readonly waitEventId?: string;
  /**
   * Optional parallel-track scope: explicit step artifact index for the
   * waiting step; overrides the index derived from the wait's artifact paths
   * or step.started history.
   */
  readonly stepIndex?: number;
}): Promise<ReplayToWaitingStepResult | { readonly status: "failure"; readonly failure: Failure }> {
  const startedEvent = options.events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_target_not_found",
        "Continue target has no workflow.started event.",
      ),
    };
  }

  if (startedEvent.workflowId !== options.workflow.id) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_workflow_mismatch",
        `Continue target workflow ${startedEvent.workflowId} does not match ${options.workflow.id}.`,
      ),
    };
  }

  if (options.events.some((event) => event.type === "workflow.completed")) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_target_not_waiting",
        "Continue target is already completed.",
      ),
    };
  }

  const scopeBranchId = options.branchId;
  if (scopeBranchId !== undefined) {
    try {
      await readBranchRunState(options.runDir, scopeBranchId);
    } catch (error) {
      return {
        status: "failure",
        failure: resumeFailure(
          "continue_target_not_found",
          `Branch ${scopeBranchId} run state is missing or unreadable: ${errorMessage(error)}`,
        ),
      };
    }
  }

  const pendingWait =
    options.waitEventId === undefined
      ? findLatestPendingWait(options.events, scopeBranchId)
      : listPendingWaits(options.events).find((event) => event.id === options.waitEventId);
  if (!pendingWait?.stepId) {
    return {
      status: "failure",
      failure: resumeFailure("continue_target_not_waiting", "Continue target has no pending wait."),
    };
  }
  if (scopeBranchId !== undefined) {
    const eventBranchId = readEventBranchId(pendingWait);
    if (eventBranchId !== undefined && eventBranchId !== scopeBranchId) {
      return {
        status: "failure",
        failure: resumeFailure(
          "continue_target_not_waiting",
          `Pending wait ${options.waitEventId ?? pendingWait.id} belongs to branch ${eventBranchId}, not ${scopeBranchId}.`,
        ),
      };
    }
  }

  const input = readPlainPayload(startedEvent, "input");
  if (!input) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_target_not_found",
        "workflow.started payload is missing input.",
      ),
    };
  }

  const waitId = readWaitId(pendingWait);
  if (!waitId) {
    return {
      status: "failure",
      failure: resumeFailure("continue_wait_invalid", "Pending wait event has no wait id."),
    };
  }

  const stepIndex =
    options.stepIndex ??
    readStepIndex(pendingWait) ??
    stepStartedOrdinalBefore(options.events, pendingWait);
  if (stepIndex === undefined) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_wait_invalid",
        `Pending wait ${waitId} has no resolvable step artifact index.`,
      ),
    };
  }

  const targetStepStartedIndex = findStepStartedIndex(options.events, pendingWait, stepIndex);
  if (targetStepStartedIndex === undefined) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_wait_invalid",
        `Pending wait ${waitId} has no matching step.started event.`,
      ),
    };
  }

  const pendingWaitIndex = options.events.indexOf(pendingWait);
  const waitIdentity =
    pendingWaitIndex === -1
      ? {}
      : recordedBranchIdentityForAttempt({
          events: options.events,
          event: pendingWait,
          eventIndex: pendingWaitIndex,
        });
  const recordedBranchKey =
    scopeBranchId === undefined
      ? waitIdentity.branchKey
      : (recordedBranchKeyForBranchId(options.events, scopeBranchId) ?? waitIdentity.branchKey);
  const targetBranchId = scopeBranchId ?? waitIdentity.branchId;
  const joinsPostContinuation =
    scopeBranchId !== undefined &&
    (await branchJoinsPostContinuation(options.events, scopeBranchId));
  const rootContext = rootInvocationContextForWorkflow(options.workflow);
  let resolvedBranchNode: StepNode | undefined;
  let initialInvocationFrames: readonly WorkflowInvocationFrame[] | undefined;
  let initialWorkflowContext: WorkflowInvocationContext | undefined;
  let branchWorkflowContext: WorkflowInvocationContext | undefined;
  if (scopeBranchId !== undefined) {
    const declarative = await resolveBranchNode({
      workflow: options.workflow,
      input,
      branchId: scopeBranchId,
      ...(recordedBranchKey === undefined ? {} : { branchKey: recordedBranchKey }),
    });
    if (declarative.status === "failure") {
      return declarative;
    }
    if (declarative.resolved !== undefined) {
      resolvedBranchNode = declarative.resolved.node as StepNode;
      initialInvocationFrames = declarative.resolved.entryState.frames;
      initialWorkflowContext = declarative.resolved.entryState.current;
      branchWorkflowContext = declarative.resolved.branchWorkflowContext;
    }
  }
  let branchEntryFromHistory = false;
  if (
    scopeBranchId !== undefined &&
    resolvedBranchNode === undefined &&
    !joinsPostContinuation &&
    recordedBranchKey !== undefined
  ) {
    // A branch created dynamically by a completed step's `do` returning
    // `parallel(...)` is absent from the declarative start tree. Resolve its
    // entry continuation from completed history instead of walking the whole
    // workflow from `start(...)`, which would mispair the branch's internal
    // completed steps with the branch boundary.
    const historyResolution = await resolveBranchNodeFromHistory({
      startNode: options.workflow.start(input as TInput),
      events: options.events,
      runDir: options.runDir,
      branchKey: recordedBranchKey,
      initialWorkflowContext: rootContext,
      rootWorkflowId: options.workflow.id,
    });
    if (historyResolution.status === "success" && historyResolution.node !== undefined) {
      const containerContext = historyResolution.branchWorkflowContext ?? rootContext;
      const entry = await branchEntryState(historyResolution.node, containerContext);
      if (entry.status === "failure") {
        return entry;
      }
      resolvedBranchNode = entry.node as StepNode;
      initialInvocationFrames = entry.state.frames;
      initialWorkflowContext = entry.state.current;
      branchWorkflowContext = containerContext;
      branchEntryFromHistory = true;
    }
  }
  const replaySourceEvents = options.events.slice(0, targetStepStartedIndex);
  // A wait on a post-join branch cannot be resolved from the workflow's
  // start tree: the branch was created by a parallel post continuation, not
  // declared in `start(...)`. Replay the whole completed history and let the
  // replay walk reconstruct the post join from the branch events. Ordinary
  // branch scopes keep the sibling-filtered walk; a branch entry resolved from
  // completed history starts inside that branch and must not replay ancestor
  // branch steps.
  const scopeReplay = scopeBranchId !== undefined && !joinsPostContinuation;
  const replay = await replayCompletedSteps({
    workflow: options.workflow,
    events: scopeReplay
      ? branchScopedReplayEvents(replaySourceEvents, scopeBranchId, {
          includeAncestorBranches: !branchEntryFromHistory,
        })
      : replaySourceEvents,
    input,
    targetStepId: pendingWait.stepId,
    runDir: options.runDir,
    ...(resolvedBranchNode === undefined ? {} : { startNode: resolvedBranchNode }),
    ...(initialInvocationFrames === undefined ? {} : { initialInvocationFrames }),
    ...(initialWorkflowContext === undefined ? {} : { initialWorkflowContext }),
    ...(targetBranchId === undefined ? {} : { targetBranchId }),
    ...(recordedBranchKey === undefined ? {} : { targetBranchKey: recordedBranchKey }),
  });
  if (replay.status === "failure") {
    return replay;
  }

  const prefix = await withStepContext(
    pendingWait.stepId,
    stepDirForIndex(options.runDir, pendingWait, stepIndex),
    async () =>
      replayWaitingStepPrefix({
        node: replay.node,
        events: options.events,
        targetStepStartedIndex,
        pendingWait,
        branchId: scopeBranchId,
      }),
  );
  if (prefix.status === "failure") {
    return prefix;
  }

  const wait = await readResumedWaitDetails(options.runDir, pendingWait, waitId, prefix.phaseIndex);
  if (wait.status === "failure") {
    return wait;
  }

  return {
    status: "success",
    input,
    node: replay.node,
    resumedStepId: pendingWait.stepId,
    sourceWaitEventId: pendingWait.id,
    stepIndex,
    phaseIndex: prefix.phaseIndex,
    phaseValue: prefix.phaseValue,
    waitOutputs: prefix.waitOutputs,
    seenWaitIds: prefix.seenWaitIds,
    ...(scopeBranchId === undefined ? {} : { branchId: scopeBranchId }),
    invocationFrames: replay.invocationFrames,
    workflowContext: replay.workflowContext,
    ...(branchWorkflowContext === undefined ? {} : { branchWorkflowContext }),
    wait: wait.wait,
  };
}

async function branchJoinsPostContinuation(
  events: readonly Event[],
  branchId: string,
): Promise<boolean> {
  const branch = deriveRunState(events).branches.find(
    (candidate) => candidate.branchId === branchId,
  );
  return branch?.joinContinuation === true;
}

async function readResumedWaitDetails(
  runDir: string,
  waitEvent: Event,
  waitId: string,
  phaseIndex: number,
): Promise<
  | {
      readonly status: "success";
      readonly wait: {
        readonly stepId: string;
        readonly waitId: string;
        readonly kind: "input" | "check";
        readonly message: string;
        readonly phaseIndex: number;
        readonly retryAfterSeconds?: number;
        readonly artifactPaths: { readonly requestFile: string; readonly answerFile: string };
        readonly outputSchema: Record<string, unknown>;
      };
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const artifactPaths = readWaitArtifactPaths(waitEvent);
  if (!artifactPaths) {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_wait_invalid",
        `Pending wait ${waitId} has no recorded artifact paths.`,
      ),
    };
  }

  const requestRead = await readWaitRequest({ runDir, requestFile: artifactPaths.requestFile });
  if (requestRead.status === "missing") {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_wait_invalid",
        `Pending wait ${waitId} has no readable wait request artifact.`,
      ),
    };
  }
  if (requestRead.status === "invalid") {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_wait_invalid",
        requestRead.reason === "missing-output-schema"
          ? `Pending wait ${waitId} request artifact is missing outputSchema.`
          : `Pending wait ${waitId} has no readable wait request artifact.`,
      ),
    };
  }

  const message =
    requestRead.request.message ??
    (typeof waitEvent.payload.message === "string" ? waitEvent.payload.message : "");
  return {
    status: "success",
    wait: {
      stepId: waitEvent.stepId ?? "",
      waitId,
      kind: requestRead.request.kind,
      message,
      phaseIndex,
      ...(requestRead.request.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: requestRead.request.retryAfterSeconds }),
      artifactPaths,
      outputSchema: requestRead.request.outputSchema,
    },
  };
}
