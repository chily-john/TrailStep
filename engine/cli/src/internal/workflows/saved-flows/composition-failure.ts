import {
  type authoring,
  isBlockedWorkflowOutput,
  isPlainObject,
  TrailStepFailureError,
} from "@trailstep/core";

import { CliCommandError } from "../../command-contract/command-contract.js";
import type { CompiledComposition, CompiledCompositionStage } from "./saved-flow-types.js";

type Event = authoring.Event;
type Failure = authoring.Failure;

const OUTPUT_STEP_PREFIX = "composition-output-";
const MAX_FAILURE_MESSAGE = 600;
const MAX_OUTPUT_SUMMARY = 300;

export type CompositionStageStatus = "blocked" | "cancelled";

/** Pure blocked/cancelled stage-output predicate shared by the boundary steps. */
export function compositionStageOutputStatus(output: unknown): CompositionStageStatus | undefined {
  if (isBlockedWorkflowOutput(output)) {
    return "blocked";
  }
  if (isPlainObject(output) && output.status === "cancelled") {
    return "cancelled";
  }
  return undefined;
}

/**
 * Builds the typed `composition_stage_failed` failure thrown by the next
 * boundary step (intermediate) or the output step (final) when a completed
 * stage workflow output carries a blocked/cancelled status.
 */
export function stageOutputStatusFailure(options: {
  readonly compositionId: string;
  readonly stage: CompiledCompositionStage;
  readonly status: CompositionStageStatus;
  readonly output: unknown;
}): TrailStepFailureError {
  const summary =
    outputSummary(options.output) ?? `Stage output reported status "${options.status}".`;
  const failure: Failure = { code: options.status, message: summary };
  return new TrailStepFailureError({
    code: "composition_stage_failed",
    message: boundText(
      `Composition ${options.compositionId} stage ${options.stage.stageId} (${options.stage.ref}) produced a ${options.status} output: ${summary}`,
      MAX_FAILURE_MESSAGE,
    ),
    details: {
      composition: options.compositionId,
      stepId: options.stage.stageId,
      ref: options.stage.ref,
      stageStatus: options.status,
      failure,
    },
  });
}

/**
 * Pure attribution over the compiled stage map and the root composition's
 * boundary-step timeline. Never relies on equality between the failing
 * step's workflowId and the stage proxy id, so nested compositions and stage
 * parallel branches attribute to the enclosing outer stage.
 */
export function attributeCompositionFailure(
  events: readonly Event[],
  failure: Failure,
  stageMap: readonly CompiledCompositionStage[],
  compositionId: string,
): CompiledCompositionStage | undefined {
  const failureIndex = findFailureEventIndex(events, failure);
  if (failureIndex === -1) {
    return undefined;
  }
  const boundaryStages = new Map(stageMap.map((stage) => [stage.boundaryStepId, stage] as const));
  let active: CompiledCompositionStage | undefined;
  for (let index = 0; index <= failureIndex; index += 1) {
    const event = events[index];
    if (event === undefined || event.workflowId !== compositionId || event.stepId === undefined) {
      continue;
    }
    if (event.stepId.startsWith(OUTPUT_STEP_PREFIX)) {
      if (event.type === "step.started" || event.type === "step.completed") {
        active = undefined;
      }
      continue;
    }
    const stage = boundaryStages.get(event.stepId);
    if (stage === undefined) {
      continue;
    }
    if (event.type === "step.started" || event.type === "step.completed") {
      active = stage;
    }
  }
  return active;
}

export interface CompositionFailureContext {
  readonly compositionId: string;
  readonly stages: readonly CompiledCompositionStage[];
}

export interface CompositionResultLike {
  readonly status: string;
  readonly failure?: Failure | undefined;
  readonly events: readonly Event[];
}

/**
 * The single CLI result-boundary wrapper for composition failures. Preserves
 * own boundary/output typed failures without double-wrapping, attributes
 * runtime stage failures (including nested compositions and parallel branches)
 * to the enclosing outer stage, and returns undefined when the failure is not
 * attributable to any active stage so existing failure mapping applies.
 */
export function compositionFailureForResult(
  result: CompositionResultLike,
  composition: CompositionFailureContext | CompiledComposition | undefined,
): CliCommandError | undefined {
  if (composition === undefined || result.status !== "failure" || result.failure === undefined) {
    return undefined;
  }
  const failure = result.failure;
  const failureDetails = isPlainObject(failure.details) ? failure.details : undefined;
  if (
    (failure.code === "composition_stage_failed" ||
      failure.code === "composition_boundary_invalid") &&
    failureDetails?.composition === composition.compositionId
  ) {
    return new CliCommandError(failure.code, failure.message, {
      ...(failure.details === undefined ? {} : { details: failure.details }),
    });
  }

  const activeStage = attributeCompositionFailure(
    result.events,
    failure,
    composition.stages,
    composition.compositionId,
  );
  if (activeStage === undefined) {
    return undefined;
  }

  const stageStatus = innerStageStatus(failure);
  const boundedFailure: Failure = {
    code: boundText(failure.code, 120),
    message: boundText(failure.message, MAX_FAILURE_MESSAGE),
  };
  const details = {
    composition: composition.compositionId,
    stepId: activeStage.stageId,
    ref: activeStage.ref,
    ...(stageStatus === undefined ? {} : { stageStatus }),
    failure: boundedFailure,
  };
  const statusPhrase = stageStatus === undefined ? "" : ` with stage status ${stageStatus}`;
  const message = boundText(
    `Composition ${composition.compositionId} stage ${activeStage.stageId} (${activeStage.ref}) failed${statusPhrase} (${boundedFailure.code}): ${boundedFailure.message}`,
    MAX_FAILURE_MESSAGE,
  );
  return new CliCommandError("composition_stage_failed", message, { details });
}

function findFailureEventIndex(events: readonly Event[], failure: Failure): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined) {
      continue;
    }
    if (event.type !== "workflow.failed" && event.type !== "step.failed") {
      continue;
    }
    const eventFailure = event.payload.failure;
    if (
      isPlainObject(eventFailure) &&
      eventFailure.code === failure.code &&
      eventFailure.message === failure.message
    ) {
      return index;
    }
  }
  return -1;
}

function innerStageStatus(failure: Failure): CompositionStageStatus | undefined {
  if (!isPlainObject(failure.details)) {
    return undefined;
  }
  const status = failure.details.stageStatus;
  return status === "blocked" || status === "cancelled" ? status : undefined;
}

function outputSummary(output: unknown): string | undefined {
  if (!isPlainObject(output)) {
    return undefined;
  }
  for (const key of ["summary", "message", "reason"]) {
    const value = output[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return boundText(value.trim(), MAX_OUTPUT_SUMMARY);
    }
  }
  return undefined;
}

function boundText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}
