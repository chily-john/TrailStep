import { jsonSchema } from "@trailstep/authoring";

import type { ArchitectureCheckpointAnswer } from "../shared/schemas.js";

export const CHECKPOINT_WAIT_PREFIX = "architecture-checkpoint";

/**
 * Deliberately permissive at the wait seam so a malformed-but-object answer
 * reaches the checkpoint's explicit `architecture_charter_checkpoint_answer_invalid`
 * failure instead of being rejected by the runtime's generic wait validation.
 * `parseCheckpointAnswer` applies the real contract.
 */
export const checkpointWaitOutput = jsonSchema<Record<string, unknown>>({
  type: "object",
  additionalProperties: true,
});

export interface FoundCheckpointAnswer extends Record<string, unknown> {
  readonly waitId: string;
  readonly value: unknown;
}

export function findCheckpointAnswer(
  waits: Readonly<Record<string, unknown>>,
): FoundCheckpointAnswer | undefined {
  const waitId = Object.keys(waits)
    .filter((id) => id.startsWith(CHECKPOINT_WAIT_PREFIX))
    .sort()
    .at(-1);
  if (waitId === undefined) {
    return undefined;
  }
  return { waitId, value: waits[waitId] };
}

export function parseCheckpointAnswer(value: unknown): ArchitectureCheckpointAnswer | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }

  const keys = Object.keys(value);
  if (keys.some((key) => key !== "action" && key !== "notes")) {
    return undefined;
  }

  const action = value.action;
  if (action !== "accept" && action !== "revise" && action !== "abort") {
    return undefined;
  }

  const notes = value.notes;
  if (notes !== undefined && typeof notes !== "string") {
    return undefined;
  }

  return notes === undefined ? { action } : { action, notes };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
