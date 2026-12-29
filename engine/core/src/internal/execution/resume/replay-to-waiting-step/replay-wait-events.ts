import { join } from "node:path";
import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import { isPlainObject } from "../../../../json/json.js";

// Single source of truth for pending-wait lookup lives in the shared wait-event
// helpers; branch scoping is part of that shared implementation.
export { findLatestPendingWait } from "../../../run-store/events/events.js";

/** Index of the `step.started` event that owns the pending wait's step. */
export function findStepStartedIndex(
  events: readonly Event[],
  pendingWait: Event,
  stepIndex: number,
): number | undefined {
  let ordinal = 0;
  for (const [index, event] of events.entries()) {
    if (event.type !== "step.started") {
      continue;
    }
    ordinal += 1;
    if (ordinal === stepIndex) {
      return index;
    }
  }

  for (let index = events.indexOf(pendingWait); index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "step.started" && event.stepId === pendingWait.stepId) {
      return index;
    }
  }

  return undefined;
}

/** Number of `step.started` events recorded before the pending wait. */
export function stepStartedOrdinalBefore(
  events: readonly Event[],
  pendingWait: Event,
): number | undefined {
  const waitIndex = events.indexOf(pendingWait);
  if (waitIndex === -1) {
    return undefined;
  }
  const count = events.slice(0, waitIndex).filter((event) => event.type === "step.started").length;
  return count > 0 ? count : undefined;
}

/** Step artifact index encoded in the wait's artifact paths. */
export function readStepIndex(event: Event): number | undefined {
  const artifactStepId = readArtifactStepId(event);
  const prefix = artifactStepId?.match(/^(\d+)-/u)?.[1];
  if (prefix === undefined) {
    return undefined;
  }

  const stepIndex = Number(prefix);
  return Number.isInteger(stepIndex) && stepIndex > 0 ? stepIndex : undefined;
}

/** Directory holding the step artifacts of the given step index. */
export function stepDirForIndex(runDir: string, event: Event, stepIndex: number): string {
  const artifactStepId =
    readArtifactStepId(event) ?? `${String(stepIndex).padStart(4, "0")}-${event.stepId ?? "step"}`;
  return join(runDir, "steps", artifactStepId);
}

function readArtifactStepId(event: Event): string | undefined {
  const artifactPaths = readWaitArtifactPaths(event);
  const path = artifactPaths?.requestFile ?? artifactPaths?.answerFile;
  return path?.match(/^steps\/([^/]+)\/waits\//u)?.[1];
}

export function readWaitArtifactPaths(
  event: Event,
): { readonly requestFile: string; readonly answerFile: string } | undefined {
  const artifactPaths = event.payload.artifactPaths;
  if (!isPlainObject(artifactPaths)) {
    return undefined;
  }

  const requestFile = artifactPaths.requestFile;
  const answerFile = artifactPaths.answerFile;
  if (typeof requestFile !== "string" || typeof answerFile !== "string") {
    return undefined;
  }

  return { requestFile, answerFile };
}

export function readWaitId(event: Event): string | undefined {
  return typeof event.payload.waitId === "string" ? event.payload.waitId : undefined;
}

export function resumeFailure(code: string, message: string): Failure {
  return { code, message };
}
