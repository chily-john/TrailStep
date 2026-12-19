import type { Event } from "../../../../contracts/events/events.types.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import type { BranchState } from "./scheduler.types.js";

export function decorateBranchEvent(
  event: Event,
  trackId: string,
  branch: BranchState,
  decorateWaits: boolean,
): Event {
  const isStepEvent =
    event.type === "step.started" ||
    event.type === "step.completed" ||
    event.type === "step.cancelled" ||
    event.type === "step.failed" ||
    event.type === "step.attemptFailed";
  const isWaitEvent =
    event.type === "wait.started" ||
    event.type === "wait.satisfied" ||
    event.type === "wait.failed";
  if ((!isStepEvent && !isWaitEvent) || (isWaitEvent && !decorateWaits)) {
    return event;
  }

  const stepArtifactPaths =
    event.stepId === undefined || branch.latestStepIndex < 1
      ? undefined
      : resolveStepArtifactPaths({
          runDir: "",
          stepId: event.stepId,
          stepIndex: branch.latestStepIndex,
        });

  return {
    ...event,
    payload: {
      ...event.payload,
      trackId,
      branchId: branch.branchId,
      ...(branch.requestedBranchId === undefined
        ? {}
        : { requestedBranchId: branch.requestedBranchId }),
      ...(stepArtifactPaths === undefined
        ? {}
        : {
            stepIndex: branch.latestStepIndex,
            stepArtifactId: stepArtifactPaths.artifactStepId,
            stepArtifactPath: stepArtifactPaths.runRelativeStepDir,
          }),
    },
  };
}

/**
 * Stateful decorator for a post-join branch resumed through the ordinary
 * single-continuation path (the scheduler is not running it). It applies the
 * same payload identity `decorateBranchEvent` gives scheduler-run branches,
 * advancing the step index on each newly started step so resumed step and
 * wait events carry the branch identity a later continue needs.
 */
export interface ResumedBranchEventDecorator {
  decorate(event: Event): Event;
  readonly latestStepIndex: number;
  readonly latestStepId: string | undefined;
}

export function createResumedBranchEventDecorator(options: {
  readonly runId: string;
  readonly branchId: string;
  readonly initialStepIndex: number;
  readonly initialStepId?: string;
}): ResumedBranchEventDecorator {
  let latestStepIndex = options.initialStepIndex;
  let latestStepId = options.initialStepId;
  const branch: BranchState = {
    branchId: options.branchId,
    status: "running",
    workflowId: "",
    createdAt: "",
    updatedAt: "",
    source: "",
    latestStepIndex,
    ...(latestStepId === undefined ? {} : { latestStepId }),
  };

  return {
    decorate(event) {
      if (event.type === "step.started" && event.stepId !== undefined) {
        latestStepIndex += 1;
        latestStepId = event.stepId;
      }
      branch.latestStepIndex = latestStepIndex;
      if (latestStepId !== undefined) {
        branch.latestStepId = latestStepId;
      }
      return decorateBranchEvent(event, options.runId, branch, true);
    },
    get latestStepIndex() {
      return latestStepIndex;
    },
    get latestStepId() {
      return latestStepId;
    },
  };
}
