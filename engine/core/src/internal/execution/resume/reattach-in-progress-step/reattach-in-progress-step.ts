import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { Schema } from "../../../../contracts/shapes/shapes.types.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult } from "../../../authoring/step/step.js";
import { firstPromptPhase, getStepPhases } from "../../../authoring/step/step.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import { readPlainPayload } from "../../../run-store/events/events.js";
import { withStepContext } from "../../../run-store/run-context/run-context.js";
import {
  resolveStepOutputSchema,
  type WorkflowInvocationContext,
  type WorkflowInvocationFrame,
  walkStepPhases,
} from "../../continuation/continuation.js";
import {
  readCompletedInteractiveOutput,
  waitForInteractiveCompletion,
} from "../../interactive-session/interactive-session.js";
import { replayCompletedSteps } from "../replay-completed-steps/replay-completed-steps.js";

/**
 * Detects the "process died mid-interactive-step" resume shape: the run's
 * last event is `interactive.sessionStarted` for a step, with nothing after
 * it — no `interactive.sessionCompleted`, `step.completed`, `step.failed`,
 * `workflow.failed`, or `workflow.completed` was ever written, because the
 * process was killed before any of those could be recorded. Anything else
 * (an already-terminal `workflow.failed`/`workflow.completed` run) is not
 * this shape, even if an interactive.sessionStarted appears earlier in
 * history — `run-workflow.ts` falls back to `replayToFailedStep` for that.
 */
export function findDanglingInteractiveSessionStart(events: readonly Event[]): Event | undefined {
  const anchor = events.at(-1);
  if (anchor?.type !== "interactive.sessionStarted" || !anchor.stepId) {
    return undefined;
  }

  const hasTerminalWorkflowEvent = events.some(
    (event) => event.type === "workflow.failed" || event.type === "workflow.completed",
  );

  return hasTerminalWorkflowEvent ? undefined : anchor;
}

export async function reattachInProgressStep<
  TInput extends PlainObject,
  TOutput extends PlainObject,
>(options: {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly events: readonly Event[];
  readonly runDir: string;
}): Promise<
  | {
      readonly status: "success";
      readonly input: PlainObject;
      readonly node: ContinuationResult;
      readonly resumedStepId: string;
      readonly sourceFailureEventId: string;
      readonly invocationFrames: readonly WorkflowInvocationFrame[];
      readonly workflowContext: WorkflowInvocationContext;
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const anchor = findDanglingInteractiveSessionStart(options.events);
  if (!anchor?.stepId) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_dangling",
        "Resume target has no dangling interactive.sessionStarted event to reattach.",
      ),
    };
  }

  const stepIndex = anchor.payload.stepIndex;
  if (typeof stepIndex !== "number") {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_missing_step_index",
        `Dangling interactive.sessionStarted event for step ${anchor.stepId} has no recorded stepIndex.`,
      ),
    };
  }

  const startedEvent = options.events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_found",
        "Resume target has no workflow.started event.",
      ),
    };
  }

  if (startedEvent.workflowId !== options.workflow.id) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_workflow_mismatch",
        `Resume target workflow ${startedEvent.workflowId} does not match ${options.workflow.id}.`,
      ),
    };
  }

  const input = readPlainPayload(startedEvent, "input");
  if (!input) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_target_not_found",
        "workflow.started payload is missing input.",
      ),
    };
  }

  const replay = await replayCompletedSteps({
    workflow: options.workflow,
    events: options.events,
    input,
    targetStepId: anchor.stepId,
    runDir: options.runDir,
  });
  if (replay.status === "failure") {
    return replay;
  }

  const { node } = replay;
  const artifactPaths = resolveStepArtifactPaths({
    runDir: options.runDir,
    stepId: anchor.stepId,
    stepIndex,
  });

  const promptPhase = firstPromptPhase(getStepPhases(node));
  const outputSchema = promptPhase ? resolveStepOutputSchema(promptPhase) : undefined;
  if (!outputSchema) {
    return {
      status: "failure",
      failure: resumeFailure(
        "resume_output_schema_unresolvable",
        `Step ${node.config.id} has no resolvable output schema to reattach with.`,
      ),
    };
  }

  const reattached = await readReattachedInteractiveOutput({
    stepId: anchor.stepId,
    interactiveFile: artifactPaths.interactiveFile,
    outputSchema,
  });
  if (reattached.status === "failure") {
    return reattached;
  }

  const nextNode = await withStepContext(anchor.stepId, artifactPaths.stepDir, async () =>
    continueAfterPromptPhase(
      node,
      outputSchema.assert(reattached.output, `step ${node.config.id} output`),
    ),
  );

  return {
    status: "success",
    input,
    node: nextNode,
    resumedStepId: anchor.stepId,
    sourceFailureEventId: anchor.id,
    invocationFrames: replay.invocationFrames,
    workflowContext: replay.workflowContext,
  };
}

/**
 * Reads the anchor step's already-existing interactive.json protocol file —
 * never spawns a new agent process. If the session was still "active" when
 * the previous process died, re-enters the same file-polling wait the live
 * dispatch path uses (`waitForInteractiveCompletion`) rather than giving up.
 */
async function readReattachedInteractiveOutput(options: {
  readonly stepId: string;
  readonly interactiveFile: string;
  readonly outputSchema: Schema;
}): Promise<
  | { readonly status: "success"; readonly output: PlainObject }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const first = await tryReadCompletedInteractiveOutput(options);
  if (first.status !== "still-active") {
    return first;
  }

  const abortController = new AbortController();
  await waitForInteractiveCompletion(options.interactiveFile, abortController.signal);

  const second = await tryReadCompletedInteractiveOutput(options);
  if (second.status !== "still-active") {
    return second;
  }

  throw new TrailStepFailureError({
    code: "interactive_session_incomplete",
    message: `Interactive agent step ${options.stepId} did not complete after reattaching.`,
  });
}

async function tryReadCompletedInteractiveOutput(options: {
  readonly stepId: string;
  readonly interactiveFile: string;
  readonly outputSchema: Schema;
}): Promise<
  | { readonly status: "success"; readonly output: PlainObject }
  | { readonly status: "failure"; readonly failure: Failure }
  | { readonly status: "still-active" }
> {
  try {
    return { status: "success", output: await readCompletedInteractiveOutput(options) };
  } catch (error) {
    if (error instanceof TrailStepFailureError) {
      if (error.failure.code === "interactive_session_incomplete") {
        return { status: "still-active" };
      }

      if (error.failure.code === "interactive_session_cancelled") {
        return {
          status: "failure",
          failure: resumeFailure(
            "resume_interactive_session_cancelled",
            `Interactive agent step ${options.stepId} was cancelled and cannot be resumed.`,
          ),
        };
      }

      if (error.failure.code === "interactive_session_invalid") {
        return {
          status: "failure",
          failure: resumeFailure(
            "resume_interactive_protocol_missing",
            `Interactive agent step ${options.stepId} has no readable interactive.json to reattach to.`,
          ),
        };
      }
    }

    throw error;
  }
}

async function continueAfterPromptPhase(
  stepNode: Extract<ContinuationResult, { kind: "step" }>,
  promptOutput: PlainObject,
): Promise<ContinuationResult> {
  let consumedPromptOutput = false;
  const result = await walkStepPhases<never>({
    stepNode,
    onPrompt: async () => {
      if (consumedPromptOutput) {
        throw new Error(`step ${stepNode.config.id} cannot reattach multiple prompt phases`);
      }
      consumedPromptOutput = true;
      return { kind: "continue", phaseValue: promptOutput };
    },
    onDo: async ({ phase, phaseValue }) => ({
      kind: "node",
      node: await phase.onOutput(phaseValue, stepNode.config.input),
    }),
    onExecutablePhaseAfterDo: () => {
      throw new Error(`step ${stepNode.config.id} has executable phases after a do phase`);
    },
    onMissingDo: () => {
      throw new Error(`step ${stepNode.config.id} has no do phase`);
    },
  });

  if (result.status === "completed") {
    return result.node;
  }
  throw new Error(`step ${stepNode.config.id} phase walk ended unexpectedly with ${result.status}`);
}

function resumeFailure(code: string, message: string): Failure {
  return { code, message };
}
