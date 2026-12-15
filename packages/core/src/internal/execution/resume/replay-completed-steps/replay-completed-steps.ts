import type { Event } from "../../../../contracts/events/events.types.js";
import { type Failure, TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelNode, StepNode } from "../../../authoring/step/step.js";
import {
  firstPromptPhase,
  getStepPhases,
  hasPromptPhase,
  isParallelNode,
  isStepNode,
} from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import { readPlainPayload } from "../../../run-store/events/events.js";
import { withStepContext } from "../../../run-store/run-context/run-context.js";
import { deriveRunState, matchPlannedBranch } from "../../../run-store/run-state/run-state.js";
import { resolveStepOutputSchema } from "../../continuation/continuation.js";

/**
 * Walks a workflow's `start(...)` continuation forward through its recorded
 * `step.completed` history — trusting each completed prompt/agent step's
 * persisted output rather than recomputing it — until it reaches
 * `targetStepId`. Shared by `replayToFailedStep` (target = the step that
 * failed) and `reattachInProgressStep` (target = a dangling interactive
 * step): both need the identical "replay what already happened" walk: only
 * their handling of the target step once reached differs.
 */
export async function replayCompletedSteps<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly input: PlainObject;
  readonly targetStepId: string;
  readonly runDir: string;
  /**
   * Optional pre-resolved start continuation. When given (e.g. a branch-scoped
   * wait resume that already resolved the branch's node out of a parallel start
   * tree), it is replayed from instead of recomputing `workflow.start(input)`.
   */
  readonly startNode?: ContinuationResult;
}): Promise<
  | { readonly status: "success"; readonly node: StepNode }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  let node: ContinuationResult =
    options.startNode ?? options.workflow.start(options.input as TInput);
  const completedAttempts = pairCompletedStepAttempts(options.events);
  const branchKeyByBranchId = readBranchKeys(options.events);
  let pendingParallel: PendingParallelJoin | undefined;

  for (const attempt of completedAttempts) {
    const { completedEvent, stepIndex } = attempt;

    // A completed parallel fan-out is part of the continuation history even
    // though its branch steps are not on the linear post-join path. Consume
    // each branch's recorded output, then replay the post continuation so the
    // walk can continue from the joined step.
    while (true) {
      if (pendingParallel !== undefined) {
        const branchId = parallelBranchIdForAttempt(
          pendingParallel.node,
          completedEvent,
          branchKeyByBranchId,
        );
        if (branchId !== undefined) {
          const recordedOutput = await readParallelBranchOutput(
            options.events,
            branchId,
            completedEvent,
          );
          if (!recordedOutput) {
            return {
              status: "failure",
              failure: replayFailure(
                "resume_missing_step_output",
                `Completed parallel branch ${branchId} has no recorded output to resume from.`,
              ),
            };
          }
          pendingParallel.branches[branchId] = recordedOutput;
          break;
        }

        node = await joinParallel(pendingParallel);
        pendingParallel = undefined;
        continue;
      }

      if (!isParallelNode(node)) {
        break;
      }

      const branchId = parallelBranchIdForAttempt(node, completedEvent, branchKeyByBranchId);
      if (branchId === undefined) {
        node = await joinParallel({ node, branches: {} });
        continue;
      }

      const recordedOutput = await readParallelBranchOutput(
        options.events,
        branchId,
        completedEvent,
      );
      if (!recordedOutput) {
        return {
          status: "failure",
          failure: replayFailure(
            "resume_missing_step_output",
            `Completed parallel branch ${branchId} has no recorded output to resume from.`,
          ),
        };
      }
      pendingParallel = { node, branches: { [branchId]: recordedOutput } };
      break;
    }

    if (pendingParallel !== undefined) {
      continue;
    }

    if (!isStepNode(node)) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_step_id_drift",
          "Completed history continues after the current workflow reaches done.",
        ),
      };
    }

    if (node.config.id !== completedEvent.stepId) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_step_id_drift",
          `Expected completed step ${node.config.id} but found ${completedEvent.stepId ?? "<missing>"}.`,
        ),
      };
    }

    if (doPhaseIsNonIdempotent(node)) {
      return {
        status: "failure",
        failure: nonIdempotentReplayFailure(node.config.id),
      };
    }

    if (hasPromptPhase(node)) {
      const recordedOutput = readPlainPayload(completedEvent, "output");
      if (!recordedOutput) {
        return {
          status: "failure",
          failure: replayFailure(
            "resume_missing_step_output",
            `Completed step ${node.config.id} has no recorded output to resume from.`,
          ),
        };
      }

      const promptPhase = firstPromptPhase(getStepPhases(node));
      const outputSchema = promptPhase ? resolveStepOutputSchema(promptPhase) : undefined;
      if (!outputSchema) {
        return {
          status: "failure",
          failure: replayFailure(
            "resume_output_schema_unresolvable",
            `Step ${node.config.id} has no resolvable output schema to replay with.`,
          ),
        };
      }
      const validatedOutput = outputSchema.assert(recordedOutput, `step ${node.config.id} output`);

      const stepDir = resolveStepArtifactPaths({
        runDir: options.runDir,
        stepId: node.config.id,
        stepIndex,
      }).stepDir;
      const completedNode = node;
      const recordedWaitOutputs = readCompletedStepWaitOutputs({
        events: options.events,
        attempt,
      });
      if (recordedWaitOutputs.status === "failure") {
        return recordedWaitOutputs;
      }
      node = await withStepContext(
        completedNode.config.id,
        stepDir,
        async () =>
          replayStepPhases(completedNode, validatedOutput, recordedWaitOutputs.waitOutputs),
        { replay: { kind: "completed-step" } },
      );
    } else {
      const stepDir = resolveStepArtifactPaths({
        runDir: options.runDir,
        stepId: node.config.id,
        stepIndex,
      }).stepDir;
      const completedNode = node;
      const recordedWaitOutputs = readCompletedStepWaitOutputs({
        events: options.events,
        attempt,
      });
      if (recordedWaitOutputs.status === "failure") {
        return recordedWaitOutputs;
      }
      node = await withStepContext(
        completedNode.config.id,
        stepDir,
        async () => replayStepPhases(completedNode, undefined, recordedWaitOutputs.waitOutputs),
        { replay: { kind: "completed-step" } },
      );
    }
  }

  if (pendingParallel !== undefined) {
    node = await joinParallel(pendingParallel);
  }

  if (!isStepNode(node) || node.config.id !== options.targetStepId) {
    return {
      status: "failure",
      failure: replayFailure(
        "resume_step_id_drift",
        `Target step ${options.targetStepId} is not the next live step.`,
      ),
    };
  }

  // Re-entering the target step re-executes its do phase. When that phase is
  // explicitly non-idempotent and the trail shows the step already failed an
  // attempt, replay must refuse rather than silently run it again.
  const nonIdempotentRefusal = nonIdempotentReplayRefusal({
    node,
    events: options.events,
    stepId: options.targetStepId,
  });
  if (nonIdempotentRefusal) {
    return { status: "failure", failure: nonIdempotentRefusal };
  }

  return { status: "success", node };
}

/**
 * Refusal for replaying a step whose do phase is explicitly non-idempotent
 * after the trail already shows a failed attempt for it.
 *
 * Shared by the resume path (which replays the full trail) and the manual
 * retry path (whose replay window excludes the failure event itself, so it
 * must consult the full trail).
 */
export function nonIdempotentReplayRefusal(options: {
  readonly node: StepNode;
  readonly events: readonly Event[];
  readonly stepId: string;
}): Failure | undefined {
  if (!doPhaseIsNonIdempotent(options.node)) {
    return undefined;
  }

  if (!targetHasFailedAttempt(options.events, options.stepId)) {
    return undefined;
  }

  return nonIdempotentReplayFailure(options.stepId);
}

function doPhaseIsNonIdempotent(node: StepNode): boolean {
  return getStepPhases(node).some((phase) => phase.kind === "do" && phase.idempotent === false);
}

function targetHasFailedAttempt(events: readonly Event[], stepId: string): boolean {
  return events.some(
    (event) =>
      event.stepId === stepId &&
      (event.type === "step.failed" || event.type === "step.attemptFailed"),
  );
}

function nonIdempotentReplayFailure(stepId: string): Failure {
  return replayFailure(
    "resume_non_idempotent_step",
    `Refusing to re-execute step '${stepId}': its do phase is marked non-idempotent (.do(fn, { idempotent: false })). Replay would have to run that phase again, and the event trail does not record the continuation it produced, so it cannot be skipped safely. Re-author the phase as idempotent (the default .do(fn)), or start a fresh run instead of resuming/retrying.`,
  );
}

async function replayStepPhases(
  stepNode: StepNode,
  recordedPromptOutput?: PlainObject,
  recordedWaitOutputs: Readonly<Record<string, PlainObject>> = {},
): Promise<ContinuationResult> {
  let phaseValue = stepNode.config.input;
  let usedRecordedPromptOutput = false;
  let nextNode: ContinuationResult | undefined;

  for (const phase of getStepPhases(stepNode)) {
    if (phase.kind === "display" || phase.kind === "wait") {
      continue;
    }

    if (nextNode !== undefined) {
      throw new TrailStepFailureError({
        code: "resume_replay_invalid_phase_order",
        message: `Step ${stepNode.config.id} cannot be replayed: it has executable phases after a do phase.`,
        details: {
          stepId: stepNode.config.id,
          hint: "A do phase must be the last phase of a step. This run cannot be resumed automatically; re-run the workflow.",
        },
      });
    }

    if (phase.kind === "prompt") {
      if (recordedPromptOutput === undefined || usedRecordedPromptOutput) {
        throw new TrailStepFailureError({
          code: "resume_replay_missing_step_output",
          message: `Step ${stepNode.config.id} cannot be replayed: it has no recorded output to replay a prompt phase.`,
          details: {
            stepId: stepNode.config.id,
            hint: "The event trail does not record the agent output this prompt phase produced. Re-run the workflow to regenerate it.",
          },
        });
      }
      phaseValue = recordedPromptOutput;
      usedRecordedPromptOutput = true;
      continue;
    }

    nextNode = await phase.onOutput(
      withWaitsDoContext(phaseValue, recordedWaitOutputs),
      stepNode.config.input,
    );
  }

  if (nextNode === undefined) {
    throw new TrailStepFailureError({
      code: "resume_replay_missing_do_phase",
      message: `Step ${stepNode.config.id} cannot be replayed: it has no do phase.`,
      details: {
        stepId: stepNode.config.id,
        hint: "A replayable step needs a do phase to produce its continuation. This run cannot be resumed automatically; re-run the workflow.",
      },
    });
  }

  return nextNode;
}

interface PendingParallelJoin {
  readonly node: ParallelNode;
  readonly branches: Record<string, PlainObject>;
}

/**
 * The branch id a completed event belongs to, matched against the parallel
 * node's children by the persisted branchKey recorded on `branch.created`.
 * Returns undefined when the completed step is the post-join continuation,
 * not a branch.
 */
function parallelBranchIdForAttempt(
  node: ParallelNode,
  completedEvent: Event,
  branchKeyByBranchId: ReadonlyMap<string, string>,
): string | undefined {
  const recordedBranchId =
    typeof completedEvent.payload.branchId === "string"
      ? completedEvent.payload.branchId
      : typeof completedEvent.payload.requestedBranchId === "string"
        ? completedEvent.payload.requestedBranchId
        : undefined;
  if (recordedBranchId === undefined) {
    return undefined;
  }
  const branchKey = branchKeyByBranchId.get(recordedBranchId);
  if (branchKey === undefined) {
    return undefined;
  }
  const match = matchPlannedBranch(node, branchKey, plannedBranchBasePath(branchKey));
  if (match === undefined) {
    return undefined;
  }
  return node.nodes.some((child) => child === match.node) ? recordedBranchId : undefined;
}

function readBranchKeys(events: readonly Event[]): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "branch.created") continue;
    const branchId = event.payload.branchId;
    const branchKey = event.payload.branchKey;
    if (typeof branchId === "string" && typeof branchKey === "string") {
      keys.set(branchId, branchKey);
    }
  }
  return keys;
}

function plannedBranchBasePath(branchKey: string): readonly number[] {
  const segments = branchKey.split("/");
  if (segments.length === 0) return [0];
  if (!segments.every((segment) => /^\d+$/.test(segment))) return [0];
  const path = segments.map(Number);
  return path.length > 1 ? path.slice(0, -1) : [0];
}

async function readParallelBranchOutput(
  events: readonly Event[],
  branchId: string,
  completedEvent: Event,
): Promise<PlainObject | undefined> {
  const fromEvent = readPlainPayload(completedEvent, "output");
  if (fromEvent !== undefined) {
    return fromEvent;
  }

  const branch = deriveRunState(events).branches.find(
    (candidate) => candidate.branchId === branchId,
  );
  return branch?.output;
}

async function joinParallel(join: PendingParallelJoin): Promise<ContinuationResult> {
  if (join.node.postContinuation === undefined) {
    return join.node;
  }

  return await join.node.postContinuation({ status: "completed", branches: join.branches });
}

interface CompletedStepAttempt {
  readonly stepId: string;
  readonly stepIndex: number;
  readonly completedEvent: Event;
  readonly startedEventIndex: number;
  readonly completedEventIndex: number;
}

interface CompletedStepAttemptStart {
  readonly event: Event;
  readonly eventIndex: number;
  readonly stepIndex: number;
}

function pairCompletedStepAttempts(events: readonly Event[]): readonly CompletedStepAttempt[] {
  const startedByStepId = new Map<string, CompletedStepAttemptStart[]>();
  const attempts: CompletedStepAttempt[] = [];
  let stepIndex = 0;

  for (const [eventIndex, event] of events.entries()) {
    if (event.type === "step.started" && event.stepId) {
      stepIndex += 1;
      const starts = startedByStepId.get(event.stepId) ?? [];
      starts.push({ event, eventIndex, stepIndex });
      startedByStepId.set(event.stepId, starts);
      continue;
    }

    if (
      (event.type === "step.completed" ||
        event.type === "step.failed" ||
        event.type === "step.cancelled") &&
      event.stepId
    ) {
      const starts = startedByStepId.get(event.stepId);
      const started = starts?.pop();
      if (!started || event.type !== "step.completed") {
        continue;
      }

      attempts.push({
        stepId: event.stepId,
        stepIndex: started.stepIndex,
        completedEvent: event,
        startedEventIndex: started.eventIndex,
        completedEventIndex: eventIndex,
      });
    }
  }

  return attempts.sort((left, right) => left.completedEventIndex - right.completedEventIndex);
}

function readCompletedStepWaitOutputs(options: {
  readonly events: readonly Event[];
  readonly attempt: CompletedStepAttempt;
}):
  | { readonly status: "success"; readonly waitOutputs: Readonly<Record<string, PlainObject>> }
  | { readonly status: "failure"; readonly failure: Failure } {
  const inStepEvents = options.events.slice(
    options.attempt.startedEventIndex + 1,
    options.attempt.completedEventIndex,
  );
  const waitOutputs = Object.create(null) as Record<string, PlainObject>;

  for (const event of inStepEvents) {
    if (event.type !== "wait.satisfied" || event.stepId !== options.attempt.stepId) {
      continue;
    }

    const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : undefined;
    const output = readPlainPayload(event, "output");
    if (!waitId || !output) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_missing_wait_output",
          `Completed step ${options.attempt.stepId} has an invalid recorded satisfied wait output.`,
        ),
      };
    }

    if (Object.hasOwn(waitOutputs, waitId)) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_duplicate_wait_id",
          `Completed step ${options.attempt.stepId} has duplicate wait id '${waitId}'.`,
        ),
      };
    }
    waitOutputs[waitId] = output;
  }

  return { status: "success", waitOutputs };
}

function withWaitsDoContext(
  output: PlainObject,
  waits: Readonly<Record<string, PlainObject>>,
): PlainObject {
  return new Proxy(output, {
    get(target, property, receiver) {
      if (property === "output") {
        return target;
      }
      if (property === "waits") {
        return waits;
      }
      return Reflect.get(target, property, receiver);
    },
    has(target, property) {
      return property === "output" || property === "waits" || Reflect.has(target, property);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === "output") {
        return { configurable: true, enumerable: false, value: target };
      }
      if (property === "waits") {
        return { configurable: true, enumerable: false, value: waits };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
}

function replayFailure(code: string, message: string): Failure {
  return { code, message };
}
