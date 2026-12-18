import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import { isPlainObject } from "../../../../json/json.js";
import type { StepNode } from "../../../authoring/step/step.js";
import {
  resolveStepOutputSchema,
  waitPhaseMatchesId,
  walkStepPhases,
} from "../../continuation/continuation.js";
import { readWaitId, resumeFailure } from "./replay-wait-events.js";

interface ReplayWaitingStepPrefixStop {
  readonly phaseIndex: number;
  readonly phaseValue: PlainObject;
  readonly waitOutputs: Record<string, PlainObject>;
  readonly seenWaitIds: readonly string[];
}

/**
 * Replays the phases of the waiting step that come before the pending wait, so
 * the resumed run continues with the same phase value and wait outputs the
 * original run had. The phase loop, duplicate-wait rule, and dynamic wait
 * matching are shared with live execution and completed-step replay.
 */
export async function replayWaitingStepPrefix(options: {
  readonly node: StepNode;
  readonly events: readonly Event[];
  readonly targetStepStartedIndex: number;
  readonly pendingWait: Event;
  readonly branchId?: string;
}): Promise<
  | {
      readonly status: "success";
      readonly phaseIndex: number;
      readonly phaseValue: PlainObject;
      readonly waitOutputs: Readonly<Record<string, PlainObject>>;
      readonly seenWaitIds: readonly string[];
    }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const waitId = readWaitId(options.pendingWait);
  const targetPhaseIndex =
    typeof options.pendingWait.payload.phaseIndex === "number"
      ? options.pendingWait.payload.phaseIndex
      : undefined;
  const pendingWaitIndex = options.events.indexOf(options.pendingWait);
  const inStepEvents = options.events.slice(options.targetStepStartedIndex + 1, pendingWaitIndex);
  const belongsToScopedBranch = (event: Event): boolean =>
    options.branchId === undefined ||
    event.payload.branchId === undefined ||
    event.payload.branchId === options.branchId;
  const promptOutputs = inStepEvents.filter(
    (event) =>
      event.type === "step.completed" &&
      event.stepId === options.node.config.id &&
      belongsToScopedBranch(event) &&
      isPlainObject(event.payload.output),
  );
  const satisfiedWaits = inStepEvents.filter(
    (event) =>
      event.type === "wait.satisfied" &&
      event.stepId === options.node.config.id &&
      belongsToScopedBranch(event) &&
      isPlainObject(event.payload.output) &&
      typeof event.payload.waitId === "string",
  );

  let promptOutputIndex = 0;
  let satisfiedWaitIndex = 0;

  const result = await walkStepPhases<ReplayWaitingStepPrefixStop>({
    stepNode: options.node,
    onPrompt: async ({ phase }) => {
      const completedEvent = promptOutputs[promptOutputIndex];
      promptOutputIndex += 1;
      if (!completedEvent || !isPlainObject(completedEvent.payload.output)) {
        return {
          kind: "failure",
          failure: resumeFailure(
            "continue_missing_step_output",
            `Step ${options.node.config.id} has no recorded prompt output before wait ${waitId ?? "<missing>"}.`,
          ),
        };
      }

      const outputSchema = resolveStepOutputSchema(phase);
      if (!outputSchema) {
        return {
          kind: "failure",
          failure: resumeFailure(
            "continue_output_schema_unresolvable",
            `Step ${options.node.config.id} has no resolvable output schema to continue with.`,
          ),
        };
      }
      return {
        kind: "continue",
        phaseValue: outputSchema.assert(
          completedEvent.payload.output,
          `step ${options.node.config.id} output`,
        ),
      };
    },
    onWait: async ({ phase, phaseValue, phaseIndex, waitOutputs, seenWaitIds }) => {
      const isTargetPhase =
        targetPhaseIndex === undefined
          ? await waitPhaseMatchesId(
              phase,
              {
                input: options.node.config.input,
                output: phaseValue,
                waits: waitOutputs,
              },
              waitId,
            )
          : phaseIndex === targetPhaseIndex;
      if (isTargetPhase) {
        return {
          kind: "stop",
          stop: {
            phaseIndex,
            phaseValue,
            waitOutputs,
            seenWaitIds: [...seenWaitIds],
          },
        };
      }

      const satisfiedEvent = satisfiedWaits[satisfiedWaitIndex];
      satisfiedWaitIndex += 1;
      const satisfiedWaitId =
        typeof satisfiedEvent?.payload.waitId === "string"
          ? satisfiedEvent.payload.waitId
          : undefined;
      if (!satisfiedWaitId || !isPlainObject(satisfiedEvent?.payload.output)) {
        return {
          kind: "failure",
          failure: resumeFailure(
            "continue_missing_wait_output",
            `Step ${options.node.config.id} has no recorded satisfied wait output before wait ${waitId ?? "<missing>"}.`,
          ),
        };
      }
      return {
        kind: "satisfied",
        waitId: satisfiedWaitId,
        output: satisfiedEvent.payload.output,
      };
    },
    onDo: async () => ({
      kind: "failure",
      failure: resumeFailure(
        "continue_wait_after_do",
        `Pending wait ${waitId ?? "<missing>"} occurs after step ${options.node.config.id}'s do phase.`,
      ),
    }),
    onMissingDo: () => ({
      status: "failure",
      failure: resumeFailure(
        "continue_wait_not_reachable",
        `Pending wait ${waitId ?? "<missing>"} was not found in step ${options.node.config.id}.`,
      ),
    }),
  });

  if (result.status === "stopped") {
    return { status: "success", ...result.stop };
  }
  if (result.status === "failure") {
    return result;
  }
  if (result.status === "duplicate-wait") {
    return {
      status: "failure",
      failure: resumeFailure(
        "continue_duplicate_wait_id",
        `Step ${options.node.config.id} has duplicate wait id '${result.waitId}'.`,
      ),
    };
  }
  return {
    status: "failure",
    failure: resumeFailure(
      "continue_wait_not_reachable",
      `Pending wait ${waitId ?? "<missing>"} was not found in step ${options.node.config.id}.`,
    ),
  };
}
